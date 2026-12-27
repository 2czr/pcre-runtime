// A statement-level trigger invalidates only modified libraries. The revision
// contains no content. Rebuilds and restores populate it through normal inserts.
const revisions = `
CREATE TABLE frame_revision(l text PRIMARY KEY,revision uuid NOT NULL);
ALTER TABLE frame_revision ENABLE ROW LEVEL SECURITY;
ALTER TABLE frame_revision FORCE ROW LEVEL SECURITY;
CREATE POLICY frame_scope ON frame_revision FOR SELECT TO pcre_app USING(l IN(SELECT * FROM accessible('retrieve')));
GRANT SELECT ON frame_revision TO pcre_app;
CREATE FUNCTION mark_frame() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='TRUNCATE' THEN
   UPDATE frame_revision SET revision=gen_random_uuid();
 ELSIF TG_OP='UPDATE' THEN
   INSERT INTO frame_revision SELECT l,gen_random_uuid() FROM
     (SELECT l FROM prior_rows UNION SELECT l FROM new_rows ORDER BY l) changed
   ON CONFLICT(l) DO UPDATE SET revision=excluded.revision;
 ELSE
   INSERT INTO frame_revision SELECT l,gen_random_uuid() FROM
     (SELECT DISTINCT l FROM changed_rows ORDER BY l) changed
   ON CONFLICT(l) DO UPDATE SET revision=excluded.revision;
 END IF;
 RETURN NULL;
END$$;
REVOKE ALL ON FUNCTION mark_frame() FROM PUBLIC;
` + ['original', 'chunk', 'edge'].map(table => `
CREATE TRIGGER frame_add AFTER INSERT ON ${table} REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION mark_frame();
CREATE TRIGGER frame_drop AFTER DELETE ON ${table} REFERENCING OLD TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION mark_frame();
CREATE TRIGGER frame_edit AFTER UPDATE ON ${table} REFERENCING OLD TABLE AS prior_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION mark_frame();
CREATE TRIGGER frame_reset AFTER TRUNCATE ON ${table} FOR EACH STATEMENT EXECUTE FUNCTION mark_frame();
`).join('');
// Keep the router, RLS and validity transitions on every hit. A version
// match permits reusing only the previously verified query's trigram scores.
const quickSignature = `SELECT encode(sha256(convert_to(session_user::text||':'||
   coalesce(string_agg(f.l||':'||f.revision,',' ORDER BY f.l COLLATE "C"),'')||':'||
   coalesce((SELECT string_agg(o.r||':'||(o.valid_until IS NULL OR o.valid_until>now())::int,',' ORDER BY o.r COLLATE "C")
       FROM original o WHERE o.l=ANY(ids) AND o.valid_from<=now()),'')||':'||
   coalesce((SELECT string_agg(r,',' ORDER BY r COLLATE "C") FROM superseded_records(ids) AS prior(r)),''),'UTF8')),'hex')
   FROM frame_revision f WHERE f.l=ANY(ids)`;
// Each policy builds its allowed set from the current login and statement snapshot.
// No caller-controlled session variables, cross-transaction result caches or RLS exemptions.
export const accessSQL = `
CREATE FUNCTION scoped_permissions() RETURNS TABLE(lib text,rights text[],assigned text,cap int,priority int,floor_tokens int,threshold int,revision int,is_history boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET plan_cache_mode=force_generic_plan ROWS 16 AS $$
BEGIN
 -- Direct roots only. Any moved, retained or nested partition uses the full ancestry walk.
 -- Both paths recompute permissions at this statement snapshot for session_user.
 IF NOT EXISTS (
   SELECT FROM access_rule a JOIN library b USING(l) JOIN partition d ON d.h=b.h AND d.p=b.p
   WHERE a.login=session_user AND (b.placement IS NOT NULL OR cardinality(b.guards)>0 OR d.parent_name IS NOT NULL)
 ) THEN
   -- Join grants by library before looking up the shared partition. Otherwise
   -- underestimated guard cardinality can produce a quadratic merge join.
   RETURN QUERY WITH direct AS MATERIALIZED (
     SELECT b.l,b.h,b.p,a.role,a.actions
     FROM access_rule a JOIN library b USING(l)
     WHERE a.login=session_user AND b.h=(SELECT i.h FROM principal i WHERE i.login=session_user)
       AND a.role IN ('editor','reader') AND 'read'=ANY(a.actions)
       AND b.placement IS NULL AND cardinality(b.guards)=0
   )
   SELECT a.l, CASE WHEN a.role='editor'
     THEN CASE WHEN d.compressible THEN a.actions ELSE array_remove(a.actions,'compress') END
     ELSE ARRAY(SELECT v FROM unnest(a.actions) v WHERE v IN ('read','retrieve','inject')) END,
     d.p,d.cap,d.priority,d.floor_tokens,d.threshold,d.revision,d.name='history'
   FROM direct a JOIN partition d ON d.h=a.h AND d.p=a.p
   WHERE d.enabled AND d.parent_name IS NULL;
   RETURN;
 END IF;
 RETURN QUERY
 WITH RECURSIVE granted AS MATERIALIZED (
   SELECT b.l,b.h,b.p AS origin_p,b.guards||ARRAY[b.p,coalesce(b.placement,b.p)] AS roots,
    coalesce(b.placement,b.p) dst,
    CASE WHEN a.role='editor' THEN a.actions ELSE ARRAY(SELECT v FROM unnest(a.actions) v WHERE v IN ('read','retrieve','inject')) END AS acts
   FROM access_rule a JOIN library b USING(l) JOIN principal i ON i.login=a.login AND i.h=b.h
   WHERE a.login=session_user AND a.role IN ('editor','reader') AND 'read'=ANY(a.actions)
 ), lineage AS (
   SELECT g.l,p.h,p.p,p.parent_name,p.enabled,p.compressible
   FROM granted g JOIN partition p ON p.h=g.h AND p.p=ANY(g.roots)
   UNION
   SELECT x.l,p.h,p.p,p.parent_name,p.enabled,p.compressible
   FROM lineage x JOIN partition p ON p.h=x.h AND p.name=x.parent_name
 ), eligible AS (
   SELECT x.l,bool_and(x.compressible) can_compress FROM lineage x GROUP BY x.l HAVING bool_and(x.enabled)
 )
 SELECT g.l,CASE WHEN e.can_compress THEN g.acts ELSE array_remove(g.acts,'compress') END,
 p.p,p.cap,p.priority,p.floor_tokens,p.threshold,p.revision,p.name='history' AND p.p=g.origin_p
 FROM granted g JOIN eligible e ON e.l=g.l JOIN partition p ON p.p=g.dst AND p.h=g.h;
END$$;
REVOKE ALL ON FUNCTION scoped_permissions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION scoped_permissions() TO pcre_app;
CREATE FUNCTION accessible(act text) RETURNS SETOF text LANGUAGE sql STABLE SECURITY INVOKER ROWS 16 AS $$
 SELECT s.lib FROM public.scoped_permissions() s WHERE act=ANY(s.rights)
$$;
REVOKE ALL ON FUNCTION accessible(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accessible(text) TO pcre_app;
-- Keep the existing scalar allowed() for point checks and write policies.
-- Bulk reads use the equivalent set-valued policy on each statement.
ALTER POLICY route ON library USING(l IN(SELECT * FROM public.accessible('read')));
ALTER POLICY view ON original USING(NOT deleted AND l IN(SELECT * FROM public.accessible('read')));
ALTER POLICY view ON chunk USING(l IN(SELECT * FROM public.accessible('retrieve')) AND r IN(SELECT r FROM original));
ALTER POLICY view ON edge USING(l IN(SELECT * FROM public.accessible('retrieve')) AND r IN(SELECT r FROM original) AND target IN(SELECT r FROM original));
CREATE INDEX original_by_library_date ON original(l,created,r);
CREATE INDEX edge_reverse ON edge(target,r);
${revisions}


-- A successor permanently retires a version once it becomes effective, even
-- if the successor is later hidden. Expose only the already readable parent
-- IDs, never the hidden successor or its content. Include this set in frame
-- signatures so a scheduled hidden successor can also expire a warm cache.
CREATE FUNCTION superseded_records(libs text[]) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp
 SET plan_cache_mode=force_generic_plan ROWS 8 AS $$
 SELECT p.r FROM original n JOIN original p ON p.r=n.parent AND p.l=n.l
 WHERE n.parent IS NOT NULL AND n.l=ANY(libs) AND n.valid_from<=now()
   AND NOT p.deleted AND allowed(p.l,'read')
$$;
REVOKE ALL ON FUNCTION superseded_records(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION superseded_records(text[]) TO pcre_app;

-- Acquire locks in a deterministic order. Re-evaluate routing after waiting for a concurrent revocation.
CREATE FUNCTION routed(proj text,subject text,inject boolean,history_only boolean DEFAULT false) RETURNS TABLE(l text,project text,topic text,generation int,state text,assigned text,cap int,priority int,floor_tokens int,threshold int,revision int,can_compress boolean)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public SET plan_cache_mode=force_generic_plan ROWS 16 AS $$
DECLARE held text[]; key text;
BEGIN
 SELECT array_agg(b.l ORDER BY b.l) INTO held FROM library b
 WHERE b.project=proj AND (subject IS NULL OR b.topic=subject) AND b.state='ready'
;
 FOREACH key IN ARRAY coalesce(held,'{}'::text[]) LOOP
   PERFORM pg_advisory_xact_lock_shared(hashtextextended(key,0));
 END LOOP;
 RETURN QUERY SELECT b.l,b.project,b.topic,b.generation,b.state,g.assigned,g.cap,g.priority,g.floor_tokens,g.threshold,g.revision,'compress'=ANY(g.rights)
 FROM library b JOIN scoped_permissions() g ON b.l=g.lib
 WHERE b.l=ANY(held) AND b.state='ready' AND 'retrieve'=ANY(g.rights) AND (NOT inject OR 'inject'=ANY(g.rights)) AND (NOT history_only OR g.is_history) ORDER BY b.l;
END$$;
REVOKE ALL ON FUNCTION routed(text,text,boolean,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION routed(text,text,boolean,boolean) TO pcre_app;

-- Keep the statement following routed() on a fresh READ COMMITTED snapshot.
-- The caller retains the transaction locks through ranking and assembly.
CREATE FUNCTION candidate_rows(proj text,subject text,inject boolean,needle text,only_libs text[] DEFAULT NULL)
RETURNS TABLE(meta jsonb,route_ms double precision,r text,c text,part text,brief jsonb,similarity real,related text[])
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public SET plan_cache_mode=force_generic_plan AS $$
DECLARE ids text[]; started timestamptz:=clock_timestamp();
BEGIN
 SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.l),'[]'::jsonb),array_agg(b.l)
 INTO meta,ids FROM routed(proj,subject,inject) b
 WHERE only_libs IS NULL OR b.l=ANY(only_libs);
 route_ms:=extract(epoch FROM clock_timestamp()-started)*1000;
 RETURN NEXT;
 IF ids IS NULL THEN RETURN; END IF;
 RETURN QUERY
 WITH eligible AS MATERIALIZED (
    SELECT o.* FROM original o WHERE o.l=ANY(ids) AND o.valid_from<=now() AND o.origin NOT LIKE 'pcre-archive/%'
 ), links AS MATERIALIZED (
    SELECT e.r,e.target FROM edge e WHERE e.l=ANY(ids)
 ), adj AS (
    SELECT a.src,array_agg(DISTINCT a.dst) linked FROM
      (SELECT e.r src,e.target dst FROM links e UNION ALL SELECT e.target,e.r FROM links e) a GROUP BY a.src
 )
 SELECT NULL::jsonb,NULL::double precision,ch.r,ch.c,ch.part,
 CASE WHEN ch.position=0 AND length(live.body)<=96 AND count(*) OVER ()<=64 THEN to_jsonb(live) END,
 similarity(ch.part,needle),coalesce(adj.linked,'{}'::text[])
 FROM chunk ch JOIN eligible live ON live.r=ch.r LEFT JOIN adj ON adj.src=ch.r
 WHERE ch.l=ANY(ids) AND (NOT inject OR ch.l IN(SELECT * FROM public.accessible('inject'))) AND live.valid_from<=now()
 AND (live.valid_until IS NULL OR live.valid_until>now())
 AND live.r NOT IN(SELECT superseded_records(ids))
 ORDER BY ch.l,live.created,ch.r,ch.position;
END$$;
REVOKE ALL ON FUNCTION candidate_rows(text,text,boolean,text,text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION candidate_rows(text,text,boolean,text,text[]) TO pcre_app;

-- Revalidate the exact ordered MVCC row versions under the caller's RLS.
-- No grants, ranking or answers are reused. A miss returns data and signature
-- from the same statement. The ordinary transaction holds all routing locks.
CREATE FUNCTION candidate_frame(proj text,subject text,inject boolean,needle text,known text,only_libs text[] DEFAULT NULL,history_only boolean DEFAULT false)
RETURNS TABLE(meta jsonb,route_ms double precision,stamp text,scores real[],items json,projection_ms double precision)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public SET plan_cache_mode=force_generic_plan SET jit=off AS $$
DECLARE ids text[]; started timestamptz:=clock_timestamp();
BEGIN
 SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.l),'[]'::jsonb),array_agg(b.l)
 INTO meta,ids FROM routed(proj,subject,inject,history_only) b
 WHERE only_libs IS NULL OR b.l=ANY(only_libs);
 route_ms:=extract(epoch FROM clock_timestamp()-started)*1000;
 IF ids IS NULL THEN items:='[]'; projection_ms:=0; RETURN NEXT; RETURN; END IF;
 started:=clock_timestamp();
 IF known IS NOT NULL AND left(known,1)='=' THEN
   SELECT (${quickSignature}) INTO stamp;
   IF stamp=substr(known,2) THEN
     projection_ms:=extract(epoch FROM clock_timestamp()-started)*1000;
     RETURN NEXT; RETURN;
   END IF;
   known:=NULL;
 END IF;
 WITH signature AS (
    SELECT (${quickSignature}) sig,
      array_agg(similarity(ch.part,needle) ORDER BY ch.c COLLATE "C") sims
    FROM chunk ch WHERE ch.l=ANY(ids) AND (NOT inject OR ch.l IN(SELECT * FROM public.accessible('inject')))
 ) SELECT q.sig,q.sims,CASE WHEN q.sig=known THEN NULL ELSE (
    WITH eligible AS MATERIALIZED (
      SELECT o.r,o.created,o.valid_until,
        CASE WHEN octet_length(o.body)<=384 AND length(o.body)<=96 THEN o END AS brief FROM original o WHERE o.l=ANY(ids) AND o.valid_from<=now() AND o.origin NOT LIKE 'pcre-archive/%'
    ), pieces AS MATERIALIZED (
      SELECT ch.c,ch.r,ch.l,ch.position,ch.part,row_number() OVER (ORDER BY ch.c COLLATE "C") AS slot FROM chunk ch
      WHERE ch.l=ANY(ids) AND (NOT inject OR ch.l IN(SELECT * FROM public.accessible('inject')))
    ), links AS MATERIALIZED (
      SELECT e.r,e.target FROM edge e WHERE e.l=ANY(ids)
    ), adj AS (
      SELECT a.src,array_agg(DISTINCT a.dst) linked FROM
        (SELECT e.r src,e.target dst FROM links e UNION ALL SELECT e.target,e.r FROM links e) a GROUP BY a.src
    )
    SELECT coalesce(json_agg(json_build_array(v.r,v.c,v.part,
      CASE WHEN v.position=0 THEN x.brief END,
      a.linked,v.slot-1) ORDER BY v.l,x.created,v.r,v.position),'[]'::json)
    FROM pieces v JOIN eligible x USING(r) LEFT JOIN adj a ON a.src=v.r
    WHERE (x.valid_until IS NULL OR x.valid_until>now())
    AND v.r NOT IN (SELECT superseded_records(ids))
 ) END INTO stamp,scores,items FROM signature q;
 projection_ms:=extract(epoch FROM clock_timestamp()-started)*1000;
 RETURN NEXT;
END$$;
REVOKE ALL ON FUNCTION candidate_frame(text,text,boolean,text,text,text[],boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION candidate_frame(text,text,boolean,text,text,text[],boolean) TO pcre_app;
`;
