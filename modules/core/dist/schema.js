import { archiveSQL } from './archive.js';
import { termSQL } from './term-search.js';
import { historySQL } from './history-policy.js';
import { integritySQL } from './history-integrity.js';
import { prefixSQL } from './prefix.js';
import { accessSQL } from './access.js';
import { governanceSQL } from './governance.js';
import { scope, id, partitions } from './identities.js';
export * from './identities.js';
export const schema = `
CREATE EXTENSION IF NOT EXISTS pg_trgm;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE ROLE pcre_app NOLOGIN NOBYPASSRLS;
CREATE TABLE harness(h text PRIMARY KEY,name text NOT NULL UNIQUE);
CREATE TABLE principal(login name PRIMARY KEY,h text NOT NULL REFERENCES harness,agent text NOT NULL, UNIQUE(h,agent));
CREATE TABLE partition(p text PRIMARY KEY,h text REFERENCES harness NOT NULL,name text NOT NULL,enabled boolean NOT NULL DEFAULT true,
 parent_name text, compressible boolean NOT NULL DEFAULT true,FOREIGN KEY(h,parent_name) REFERENCES partition(h,name),cap int NOT NULL DEFAULT 8192,priority int NOT NULL DEFAULT 50,revision int NOT NULL DEFAULT 1, UNIQUE(h,p),UNIQUE(h,name));
CREATE TABLE library(l text PRIMARY KEY,h text NOT NULL,p text NOT NULL,project text NOT NULL,topic text NOT NULL,
 placement text, guards text[] NOT NULL DEFAULT '{}',state text NOT NULL DEFAULT 'ready',generation int NOT NULL DEFAULT 1, UNIQUE(h,p,l),UNIQUE(h,p,project,topic),
 FOREIGN KEY(h,p) REFERENCES partition(h,p));
CREATE INDEX routes ON library(h,project,topic);
CREATE TABLE access_rule(login name REFERENCES principal,l text REFERENCES library,role text NOT NULL,actions text[] NOT NULL,PRIMARY KEY(login,l));
CREATE TABLE original(r text PRIMARY KEY,h text NOT NULL,p text NOT NULL,l text NOT NULL,k text NOT NULL,v text NOT NULL UNIQUE,s text NOT NULL UNIQUE,
 event text NOT NULL,body text NOT NULL,digest text NOT NULL,origin text NOT NULL,created timestamptz NOT NULL DEFAULT now(),
 UNIQUE(h,p,l,r),UNIQUE(h,l,event),UNIQUE(h,p,l,r,k,v,s),FOREIGN KEY(h,p,l) REFERENCES library(h,p,l));
CREATE TABLE chunk(c text PRIMARY KEY,h text NOT NULL,p text NOT NULL,l text NOT NULL,r text NOT NULL,k text NOT NULL,v text NOT NULL,s text NOT NULL,
 position int NOT NULL, part text NOT NULL, UNIQUE(r,position),FOREIGN KEY(h,p,l,r,k,v,s) REFERENCES original(h,p,l,r,k,v,s));
CREATE INDEX chunk_trgm ON chunk USING gin(part gin_trgm_ops);
CREATE INDEX chunk_lib ON chunk(l,r);
CREATE TABLE edge(h text NOT NULL,p text NOT NULL,l text NOT NULL,r text NOT NULL,target text NOT NULL,PRIMARY KEY(r,target),
 FOREIGN KEY(h,p,l,r) REFERENCES original(h,p,l,r),FOREIGN KEY(h,p,l,target) REFERENCES original(h,p,l,r));
CREATE TABLE audit(n bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,who name NOT NULL DEFAULT session_user,action text NOT NULL,subject text,at timestamptz NOT NULL DEFAULT now());
CREATE FUNCTION allowed(lib text,act text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
 roots text[];
 needs_walk boolean;
BEGIN
 -- Resolve the current principal and the required action on every call. Only query plans
 -- are reusable. A grant, revocation, move or policy change is never cached in a session.
 SELECT b.guards||ARRAY[b.p,coalesce(b.placement,b.p)],
        (d.parent_name IS NOT NULL OR b.placement IS NOT NULL OR cardinality(b.guards)>0)
 INTO roots,needs_walk
 FROM access_rule a
 JOIN library b ON a.l=b.l
 JOIN principal i ON i.login=a.login AND i.h=b.h
 JOIN partition d ON d.p=b.p AND d.h=i.h
 WHERE i.login=session_user AND a.l=lib AND act=ANY(a.actions)
 AND (a.role='editor' OR (a.role='reader' AND act=ANY(ARRAY['read','retrieve','inject'])))
 AND d.enabled AND (act<>'compress' OR d.compressible);
 IF NOT FOUND THEN RETURN false; END IF;
 -- For an unmoved root the only partition in the closure was checked above.
 IF NOT needs_walk THEN RETURN true; END IF;
 RETURN NOT EXISTS(
   WITH RECURSIVE ancestry AS (
     SELECT z.h,z.p,z.parent_name,z.enabled,z.compressible FROM partition z WHERE z.p=ANY(roots)
     UNION SELECT z.h,z.p,z.parent_name,z.enabled,z.compressible
       FROM ancestry a JOIN partition z ON z.h=a.h AND z.name=a.parent_name
   )
   SELECT FROM ancestry WHERE NOT enabled OR (act='compress' AND NOT compressible)
 );
END$$;
REVOKE ALL ON FUNCTION allowed(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION allowed(text,text) TO pcre_app;
GRANT SELECT ON library,original,chunk,edge TO pcre_app;
GRANT INSERT ON original,chunk,edge TO pcre_app;
GRANT INSERT(action,subject) ON audit TO pcre_app;
ALTER TABLE library ENABLE ROW LEVEL SECURITY;
ALTER TABLE library FORCE ROW LEVEL SECURITY;
CREATE POLICY route ON library FOR SELECT TO pcre_app USING(allowed(l,'read'));
` +
    ['original', 'chunk', 'edge']
        .map((table) => `
ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
CREATE POLICY view ON ${table} FOR SELECT TO pcre_app USING (allowed(l,'read') ${table === 'original' ? '' : "AND allowed(l,'retrieve')"});
CREATE POLICY save ON ${table} FOR INSERT TO pcre_app WITH CHECK(allowed(l,'write') ${table === 'edge' ? "AND allowed(l,'cross_reference')" : ''});
`)
        .join('\n') +
    governanceSQL + accessSQL + prefixSQL + historySQL + integritySQL + termSQL + archiveSQL;
export async function createController(owner, password) {
    if (!/^[a-zA-Z0-9_-]{32,128}$/.test(password))
        throw Error('Invalid control credential');
    await owner.query("CREATE ROLE pcre_controller LOGIN NOSUPERUSER NOBYPASSRLS IN ROLE pcre_management PASSWORD '" +
        password +
        "'");
}
export async function bootstrap(owner, users) {
    await provision(owner, users, true);
}
export async function provision(owner, users, initialize = false) {
    const db = await owner.connect();
    try {
        await db.query('BEGIN');
        if (initialize)
            await db.query(schema);
        for (const u of users) {
            if (!/^v2_[a-z0-9_]{2,36}$/.test(u.login) || !/^[a-zA-Z0-9_-]{32,128}$/.test(u.password))
                throw Error('Invalid service role');
            const name = scope.parse(u.harness);
            const h = (await db.query('INSERT INTO harness VALUES($1,$2) ON CONFLICT(name) DO UPDATE SET name=EXCLUDED.name RETURNING h', [id('harness'), name])).rows[0].h;
            for (const part of partitions)
                await db.query('INSERT INTO partition(p,h,name,priority,compressible) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [id('partition'), h, part.name, part.priority, part.compressible]);
            await db.query('CREATE ROLE ' +
                u.login +
                " LOGIN NOSUPERUSER NOBYPASSRLS IN ROLE pcre_app PASSWORD '" +
                u.password +
                "'");
            await db.query('INSERT INTO principal VALUES($1,$2,$3)', [u.login, h, scope.parse(u.agent)]);
        }
        await db.query('COMMIT');
    }
    catch (e) {
        await db.query('ROLLBACK');
        throw e;
    }
    finally {
        db.release();
    }
}
