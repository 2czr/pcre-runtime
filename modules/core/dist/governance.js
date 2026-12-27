import { z } from 'zod';
import { id, parseId, partitions } from './identities.js';
const scope = z
    .string()
    .min(1)
    .max(100)
    .regex(/^[\p{L}\p{N}_.-]+$/u);
export const governanceSQL = `
ALTER TABLE library 
 ADD FOREIGN KEY(h,placement) REFERENCES partition(h,p);
ALTER TABLE partition ADD COLUMN floor_tokens int DEFAULT 0 NOT NULL,ADD COLUMN threshold int DEFAULT 2048 NOT NULL;
CREATE TABLE policy_history(p text REFERENCES partition,revision int, snapshot jsonb NOT NULL, PRIMARY KEY(p,revision));
-- pg_restore starts with an empty search_path. Resolve the audit table here.
CREATE FUNCTION record_policy() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 INSERT INTO policy_history VALUES(NEW.p,NEW.revision,to_jsonb(NEW)) ON CONFLICT DO NOTHING;
 RETURN NEW;
END$$;
CREATE TRIGGER remember AFTER INSERT OR UPDATE ON partition FOR EACH ROW EXECUTE FUNCTION record_policy();
CREATE FUNCTION settings(lib text) RETURNS TABLE(assigned text,cap int,priority int,floor_tokens int,threshold int,revision int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT d.p,d.cap,d.priority,d.floor_tokens,d.threshold,d.revision FROM library b JOIN partition d ON d.p=coalesce(b.placement,b.p)
 WHERE b.l=lib AND allowed(lib,'read')
$$;
REVOKE ALL ON FUNCTION settings(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION settings(text) TO pcre_app;
ALTER TABLE original ADD COLUMN parent text, ADD COLUMN valid_from timestamptz NOT NULL DEFAULT now(), ADD COLUMN valid_until timestamptz,
 ADD COLUMN deleted boolean NOT NULL DEFAULT false,
 ADD FOREIGN KEY(h,p,l,parent) REFERENCES original(h,p,l,r),
 ADD CHECK(valid_until IS NULL OR valid_until>valid_from);
CREATE UNIQUE INDEX one_successor ON original(parent) WHERE parent IS NOT NULL;
CREATE FUNCTION visible(rec text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM original WHERE r=rec AND NOT deleted AND allowed(l,'read'))
$$;
CREATE FUNCTION toggle_record(rec text,hidden boolean,lib text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 UPDATE original SET deleted=hidden WHERE l=lib AND r=rec AND allowed(l,'read') AND allowed(l,CASE WHEN hidden THEN 'delete' ELSE 'restore' END);
 RETURN FOUND;
END$$;
REVOKE ALL ON FUNCTION visible(text),toggle_record(text,boolean,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION visible(text),toggle_record(text,boolean,text) TO pcre_app;
ALTER POLICY view ON original USING(allowed(l,'read') AND NOT deleted);
ALTER POLICY view ON chunk USING(allowed(l,'read') AND allowed(l,'retrieve') AND visible(r));
ALTER POLICY view ON edge USING(allowed(l,'read') AND allowed(l,'retrieve') AND visible(r) AND visible(target));
REVOKE INSERT ON original FROM pcre_app;
GRANT INSERT(r,h,p,l,k,v,s,event,body,digest,origin,parent,valid_from,valid_until) ON original TO pcre_app;
CREATE TABLE compression_log(r text REFERENCES original,method text NOT NULL, digest text NOT NULL, tokens int NOT NULL, who name DEFAULT session_user, at timestamptz DEFAULT now());
GRANT INSERT(r,method,digest,tokens) ON compression_log TO pcre_app;
CREATE ROLE pcre_manage_partition NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE pcre_manage_policy NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE pcre_management NOLOGIN NOSUPERUSER NOBYPASSRLS IN ROLE pcre_manage_partition,pcre_manage_policy;
GRANT SELECT ON harness,principal,partition,policy_history,library,original,access_rule,audit,chunk TO pcre_management;
GRANT INSERT,UPDATE ON partition,harness,library,access_rule TO pcre_management;
GRANT INSERT ON audit,policy_history,chunk TO pcre_management;
GRANT DELETE ON access_rule,chunk TO pcre_management;
CREATE POLICY control_library ON library TO pcre_management USING(true) WITH CHECK(true);
CREATE POLICY control_original ON original FOR SELECT TO pcre_management USING(true);
CREATE POLICY control_chunks ON chunk TO pcre_management USING(true) WITH CHECK(true);
`;
const base = { harness: scope, name: scope };
export const operations = [
    z.strictObject({ op: z.literal('harness'), harness: scope }),
    z.strictObject({ op: z.literal('history'), harness: scope }),
    z.strictObject({
        op: z.literal('partition'),
        ...base,
        expected: z.int().nonnegative(),
        enabled: z.boolean(),
        cap: z.int().min(1).max(1000000),
        floor: z.int().min(0),
        threshold: z.int().min(1),
        priority: z.int().min(0).max(100),
        parent: scope.nullable().optional(),
    }),
    z.strictObject({
        op: z.literal('rollback'),
        ...base,
        expected: z.int().positive(),
        revision: z.int().positive(),
    }),
    z.strictObject({ op: z.literal('move'), ...base, libraries: z.array(scope).min(1).max(100) }),
    z.strictObject({ op: z.literal('inventory'), harness: scope }),
];
export async function govern(c, x) {
    if (x.op === 'harness') {
        const result = await c.query('INSERT INTO harness VALUES($1,$2) RETURNING *', [
            id('harness'),
            x.harness,
        ]);
        for (const template of partitions)
            await c.query('INSERT INTO partition(p,h,name,priority,compressible) VALUES($1,$2,$3,$4,$5)', [
                id('partition'),
                result.rows[0].h,
                template.name,
                template.priority,
                template.compressible,
            ]);
        return result.rows[0];
    }
    const harness = (await c.query('SELECT h FROM harness WHERE name=$1 FOR UPDATE', [x.harness]))
        .rows[0];
    if (!harness)
        throw Error('Unknown harness');
    const h = harness.h;
    if (x.op === 'history') {
        const log = await c.query("SELECT n,at,action,subject FROM audit WHERE subject IS NOT NULL AND action IN ('move','rollback','partition','create','grant','revoke','harness') ORDER BY n");
        const owned = new Set((await c.query('SELECT l FROM library WHERE h=$1', [h])).rows.map((r) => r.l));
        const changes = log.rows
            .map((row) => ({ ...row, subject: JSON.parse(row.subject) }))
            .filter((row) => row.subject.harness === x.harness || owned.has(row.subject.library));
        const replay = new Map();
        for (const { action, subject } of changes) {
            const key = subject.login + '/' + subject.library;
            if (action === 'grant')
                replay.set(key, subject);
            if (action === 'revoke')
                replay.delete(key);
        }
        return { changes, historicalGrants: [...replay.values()] };
    }
    if (x.op === 'inventory')
        return {
            partitions: (await c.query('SELECT * FROM partition WHERE h=$1 ORDER BY name', [h])).rows,
            libraries: (await c.query('SELECT * FROM library WHERE h=$1 ORDER BY l', [h])).rows,
            audit: (await c.query('SELECT n,who,action,at FROM audit WHERE who IN(SELECT login FROM principal WHERE h=$1) ORDER BY n DESC LIMIT 100', [h])).rows,
            grants: (await c.query('SELECT login,l,role,actions FROM access_rule JOIN library USING(l) WHERE h=$1', [h])).rows,
            versions: (await c.query('SELECT p,policy_history.revision,snapshot FROM policy_history JOIN partition USING(p) WHERE h=$1', [h])).rows,
            knowledge: (await c.query('SELECT k,r,v,s,parent,l,valid_from,valid_until,deleted,digest FROM original WHERE h=$1', [h])).rows,
        };
    const p = (await c.query('SELECT * FROM partition WHERE h=$1 AND name=$2 FOR UPDATE', [h, x.name])).rows[0];
    if (x.op === 'move') {
        if (!p?.enabled)
            throw Error('Select active destination');
        const moved = [];
        for (const l of [...new Set(x.libraries.map((t) => parseId('library', t)))].sort()) {
            await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [l]);
            const result = await c.query(`UPDATE library SET guards=ARRAY(SELECT DISTINCT unnest(guards||ARRAY[p,coalesce(placement,p)])),placement=$1 WHERE l=$2 AND h=$3 RETURNING *`, [p.p, l, h]);
            if (!result.rowCount)
                throw Error('Unknown library');
            moved.push(result.rows[0]);
        }
        return moved;
    }
    if ((p?.revision ?? 0) !== x.expected)
        throw Error('Policy version conflict');
    if (x.op === 'partition' && x.floor > x.cap)
        throw Error('Reservation exceeds cap');
    const policy = x.op === 'rollback'
        ? (await c.query('SELECT snapshot FROM policy_history WHERE p=$1 AND revision=$2', [
            p.p,
            x.revision,
        ])).rows[0]?.snapshot
        : {
            enabled: x.enabled,
            parent_name: x.parent === undefined ? p?.parent_name : x.parent,
            cap: x.cap,
            priority: x.priority,
            floor_tokens: x.floor,
            threshold: x.threshold,
        };
    if (!policy)
        throw Error('No such policy');
    const parent = x.op === 'rollback' ? p.parent_name : policy.parent_name;
    if (parent) {
        const ancestors = await c.query(`WITH RECURSIVE chain AS (
   SELECT name,parent_name FROM partition WHERE h=$1 AND name=$2
   UNION SELECT p.name,p.parent_name FROM chain c JOIN partition p ON p.name=c.parent_name AND p.h=$1
   ) SELECT name FROM chain`, [h, parent]);
        if (!ancestors.rowCount || ancestors.rows.some((row) => row.name === x.name))
            throw Error('Invalid parent');
    }
    const values = [
        p?.p ?? id('partition'),
        h,
        x.name,
        x.op === 'rollback' ? p.enabled : policy.enabled,
        policy.cap,
        policy.priority,
        policy.floor_tokens,
        policy.threshold,
        parent,
    ];
    return (await c.query(`INSERT INTO partition(p,h,name,enabled,cap,priority,floor_tokens,threshold,parent_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
 ON CONFLICT(p) DO UPDATE SET enabled=$4,cap=$5,priority=$6,floor_tokens=$7,threshold=$8,parent_name=$9,revision=partition.revision+1 RETURNING *`, values)).rows[0];
}
