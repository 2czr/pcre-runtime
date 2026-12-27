import { assembled, layout, orderedChunks } from './chunk-integrity.js';
import { digest } from './retrieval.js';
import { schema } from './schema.js';
const tables = [
    'harness',
    'partition',
    'policy_history',
    'library',
    'original',
    'chunk',
    'edge',
    'compression_log',
    'history_rule',
    'history_state',
    'audit',
];
export async function backup(owner) {
    const db = await owner.connect();
    try {
        await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const state = { format: 2, schemaHash: digest(schema), data: {} };
        for (const table of tables) {
            const value = table === 'audit' ? "to_jsonb(t)||jsonb_build_object('n',n::text)" : 'to_jsonb(t)';
            state.data[table] = (await db.query('SELECT ' + value + ' AS row FROM ' + table + ' t')).rows.map((r) => r.row);
        }
        for (const row of state.data.original)
            if (digest(row.body) !== row.digest)
                throw Error('Damaged original');
        const payload = JSON.stringify(state);
        await db.query('COMMIT');
        return { payload, checksum: digest(payload) };
    }
    catch (e) {
        await db.query('ROLLBACK');
        throw e;
    }
    finally {
        db.release();
    }
}
// Only a freshly bootstrapped, empty database may receive a snapshot.
// Neither credentials nor historic authorizations are ever imported.
export async function restore(owner, archive) {
    if (digest(archive.payload) !== archive.checksum)
        throw Error('Checksum mismatch');
    const state = JSON.parse(archive.payload);
    // Compatible format-2 backups share the same data columns. A fresh database supplies
    // active policies and functions. Backup payloads never supply SQL, logins or grants.
    const withHistory = [
        digest(schema),
        '248c20b092614e8adf34e36d0279e055b4d65cefb84dcf27583b26c96822ce1c', // local.13–15
        '3fe382db4b0d218853dfae20d963c44b2708ddcb98a1fd497c0fa2dcabfff3d4', // local.12
        '0d2d6d031512a301ee29fded50e0ce43300167ba558d003c0f04692df1b14019', // local.11
        '3924facc6fe695ca63cb1ccd79c9acd8af787b982609509c3b67351f8ebad3ab', // local.10
        'bc6c4088f8d24ed67f0d681f0872c30f71ef2811a9f5d9452e659d7c3dc3e1a9', // local.9, same data tables
        '2793c7c3a3cb2b01748b9d49abf8982332b301de69f5ae6bef1cc924245dd436', // local.8 before indexed literal search
        '89ad71ac29e82d9788e811b4a49b7efb97d79a12fd29e923b4f6ca31cc81a339',
        '87791ad741f5cd6dd5ba4a2a02c52e37195e508ecd2a9dd61a84f88f9168d4ee',
        '113f3633f017cebe71582eec1e6d3e57703700179fd700768f190c4c25264e44',
        'a56db6c021fde3399ceefe74a989f258079923d0be39c675f79fa674253f9800', // history tables, before integrity predicate
    ];
    const supported = [
        ...withHistory,
        'bcb3426daafef304b978f15a24ee1e407148afbc6cab35ccef542f8b71d9ca4c',
        '896f6e82a44d5cef110b6a0d0647e225f43bbde8a98287a9d4cde033fc3bb713', // delivery contract, identical tables
        '8f891e03306f98be0d5c969cdf8e4c98394103a77cf2c6dfe93de2243d72129b', // pre-delivery, same columns
        '60303f1306861db8655e3614660d88e7ad56102833bd6d827a888033f758b1fa', // beta.1
        '749e3e44e64df405ad35b31c219c549ae9e1c654e425f64ec750312ee4dea5bb', // a0320d3
        'c990887a4ac75b7c6487a03ce4d17497e4ce84bb9a345068f33ad3cb56b4dce9', // d8a679d
    ];
    if (state.format !== 2 || !supported.includes(state.schemaHash))
        throw Error('Schema mismatch');
    const db = await owner.connect();
    try {
        await db.query('BEGIN');
        await db.query('LOCK TABLE harness,principal,access_rule,original IN ACCESS EXCLUSIVE MODE');
        if ((await db.query('SELECT h FROM harness LIMIT 1')).rowCount)
            throw Error('Nonempty target');
        for (const table of tables) {
            if (!withHistory.includes(state.schemaHash) && (table === 'history_rule' || table === 'history_state'))
                continue;
            const rows = state.data[table];
            if (!Array.isArray(rows))
                throw Error('Invalid snapshot');
            if (table === 'original')
                for (const row of rows)
                    if (digest(row.body) !== row.digest)
                        throw Error('Damaged original');
            if (table === 'policy_history')
                await db.query('DELETE FROM policy_history');
            const override = table === 'audit' ? ' OVERRIDING SYSTEM VALUE' : '';
            await db.query('INSERT INTO ' +
                table +
                override +
                ' SELECT * FROM jsonb_populate_recordset(null::' +
                table +
                ',$1::jsonb)', [JSON.stringify(rows)]);
        }
        const violations = await db.query(`SELECT r FROM original o WHERE (
    SELECT count(ch.c)>0 AND bool_and(${layout}) AND ${assembled} COLLATE "C"=o.body
    FROM (${orderedChunks}) ch
  ) IS NOT TRUE
  OR EXISTS(SELECT FROM original parent WHERE parent.r=o.parent AND (o.k<>parent.k OR parent.valid_from>o.valid_from))
  UNION ALL SELECT p FROM partition t WHERE NOT EXISTS (SELECT FROM policy_history s WHERE s.p=t.p AND s.revision=t.revision AND s.snapshot=to_jsonb(t))
  UNION ALL SELECT l FROM library b WHERE EXISTS(SELECT FROM unnest(b.guards) g WHERE NOT EXISTS(SELECT FROM partition p WHERE p.h=b.h AND p.p=g))`);
        if (violations.rowCount)
            throw Error('Invalid provenance');
        // Restore only valid archival mappings. Deleted and superseded originals
        // may remain in the archive, but are rechecked before each recovery.
        const invalidHistory = await db.query(`SELECT h.task FROM history_state h
      LEFT JOIN LATERAL jsonb_array_elements(h.state->'rows') AS item ON true
      LEFT JOIN original o ON o.r=item->>'record' AND o.l=h.l
      WHERE jsonb_typeof(h.state->'rows') IS DISTINCT FROM 'array'
        OR h.generation<1 OR jsonb_array_length(h.state->'rows')>512
        OR (item IS NOT NULL AND (
          o.r IS NULL OR o.v IS DISTINCT FROM item->>'version'
          OR o.s IS DISTINCT FROM item->>'source'
          OR o.digest IS DISTINCT FROM item->>'digest'
          OR o.origin IS DISTINCT FROM 'pcre-archive/'||(item->>'role')||'/'||h.task
        )) LIMIT 1`);
        if (invalidHistory.rowCount)
            throw Error('Invalid history provenance');
        await db.query("SELECT setval(pg_get_serial_sequence('audit','n'),coalesce(max(n),0)+1,false) FROM audit");
        await db.query("INSERT INTO audit(action) VALUES('restore')");
        await db.query('COMMIT');
        return { records: state.data.original.length, grants: 0 };
    }
    catch (e) {
        await db.query('ROLLBACK');
        throw e;
    }
    finally {
        db.release();
    }
}
