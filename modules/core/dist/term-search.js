export const termSQL = `
-- Topic-only literal search. Lock readable libraries in the same order as
-- routed(), then check the login again on a new statement snapshot.
CREATE FUNCTION term_routes(proj text,subject text)
RETURNS TABLE(l text,project text,topic text,generation int,state text,assigned text,cap int,priority int,floor_tokens int,threshold int,revision int,can_compress boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET plan_cache_mode=force_generic_plan AS $$
DECLARE held text[]; key text;
BEGIN
 SELECT array_agg(b.l ORDER BY b.l) INTO held FROM library b JOIN principal i ON i.h=b.h
 WHERE i.login=session_user AND b.project=proj AND b.topic=subject AND b.state='ready' AND allowed(b.l,'read');
 FOREACH key IN ARRAY coalesce(held,'{}'::text[]) LOOP
   PERFORM pg_advisory_xact_lock_shared(hashtextextended(key,0));
 END LOOP;
 RETURN QUERY SELECT b.l,b.project,b.topic,b.generation,b.state,d.p,d.cap,d.priority,d.floor_tokens,
    d.threshold,d.revision,allowed(b.l,'compress')
 FROM library b JOIN partition d ON d.h=b.h AND d.p=coalesce(b.placement,b.p)
 WHERE b.l=ANY(held) AND b.project=proj AND b.topic=subject AND b.state='ready'
   AND allowed(b.l,'read') AND allowed(b.l,'retrieve') ORDER BY b.l;
END$$;
REVOKE ALL ON FUNCTION term_routes(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION term_routes(text,text) TO pcre_app;

-- Return references only. Direct callers cannot supply a predicate or SQL.
-- RLS applies again to the final original returned by the invoking query.
CREATE FUNCTION term_refs(lib text,words text[])
RETURNS TABLE(rec text,chunk_id text,first_pos int,span int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp
 SET plan_cache_mode=force_generic_plan ROWS 8 AS $$
DECLARE needle text; discriminator text;
BEGIN
 IF words IS NULL OR cardinality(words) NOT BETWEEN 1 AND 8 OR
    EXISTS(SELECT FROM unnest(words) w WHERE w IS NULL OR length(w) NOT BETWEEN 1 AND 256)
    OR NOT allowed(lib,'read') OR NOT allowed(lib,'retrieve')
    OR NOT EXISTS(SELECT FROM library b WHERE b.l=lib AND b.state='ready') THEN RETURN; END IF;
 -- 112 characters per chunk with stride 96 guarantee coverage of every
 -- 17-character substring. A literal alphanumeric run needs no LIKE escapes.
 SELECT '%'||substring(w from '[[:alnum:]]{3,17}')||'%' INTO needle FROM unnest(words) w
 WHERE w ~ '[[:alnum:]]{3}' ORDER BY length(w) LIMIT 1;
 -- Filter cheap misses before computing character offsets on large text.
 SELECT '%'||substring(w from '[[:alnum:]]{3,17}')||'%' INTO discriminator FROM unnest(words) w
 WHERE w ~ '[[:alnum:]]{3}' AND '%'||substring(w from '[[:alnum:]]{3,17}')||'%'<>needle
 ORDER BY length(w) DESC LIMIT 1;
 RETURN QUERY
 WITH candidates AS MATERIALIZED (
   SELECT DISTINCT ch.r FROM chunk ch
   WHERE needle IS NOT NULL AND ch.l=lib AND ch.part LIKE needle
   UNION ALL
   SELECT o.r FROM original o WHERE needle IS NULL AND o.l=lib
 ), matched AS MATERIALIZED (
   SELECT o.r,p.pos,p.width FROM candidates t
   CROSS JOIN LATERAL (SELECT * FROM original o WHERE o.r=t.r AND o.l=lib LIMIT 1) o
   CROSS JOIN LATERAL (
     SELECT min(n)-1 AS pos,max(n)-min(n) AS width
     FROM (SELECT strpos(o.body,w) AS n FROM unnest(words) w OFFSET 0) offsets HAVING min(n)>0
   ) p
   WHERE (discriminator IS NULL OR o.body COLLATE "C" LIKE discriminator)
     AND NOT o.deleted AND o.origin NOT LIKE 'pcre-archive/%'
     AND o.valid_from<=statement_timestamp() AND (o.valid_until IS NULL OR o.valid_until>statement_timestamp())
     AND NOT EXISTS(SELECT FROM original n WHERE n.parent=o.r AND n.valid_from<=statement_timestamp())
 )
 SELECT m.r,ch.c,m.pos,m.width FROM matched m
 JOIN chunk ch ON ch.r=m.r AND ch.position=(m.pos/96)*96 AND ch.l=lib;
END$$;
REVOKE ALL ON FUNCTION term_refs(text,text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION term_refs(text,text[]) TO pcre_app;

-- Each call has a single implicit transaction. Route first, then issue a
-- separate statement under READ COMMITTED after the locks have been acquired.
-- The invoking login must pass original RLS. Validate content before commit.
CREATE FUNCTION term_search(proj text,subject text,words text[],take_rows int)
RETURNS TABLE(meta jsonb,route_ms double precision,item original,ptr text,width int)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp
 SET plan_cache_mode=force_generic_plan AS $$
DECLARE ids text[]; started timestamptz; hit record;
BEGIN
 INSERT INTO audit(action) VALUES('search');
 started:=clock_timestamp();
 SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.l),'[]'::jsonb),array_agg(b.l)
 INTO meta,ids FROM term_routes(proj,subject) b;
 route_ms:=extract(epoch FROM clock_timestamp()-started)*1000;
 RETURN NEXT;
 IF ids IS NULL THEN RETURN; END IF;
 meta:=NULL;
 route_ms:=NULL;
 FOR hit IN
   WITH ranked AS (
     SELECT DISTINCT ON(o.digest) o.source,f.chunk_id,f.first_pos,f.span,o.created,o.r
     FROM unnest(ids) lib CROSS JOIN LATERAL term_refs(lib,words) f
     CROSS JOIN LATERAL (
       SELECT doc AS source,doc.r,doc.digest,doc.created FROM original doc
       WHERE doc.r=f.rec AND doc.l=lib LIMIT 1
     ) o
     ORDER BY o.digest,f.span,f.first_pos,o.created,o.r
   )
   SELECT * FROM ranked ORDER BY span,first_pos,created,r LIMIT least(30,greatest(1,take_rows))
 LOOP
   item:=hit.source;
   IF encode(sha256(convert_to(item.body,'UTF8')),'hex')<>item.digest THEN
     RAISE EXCEPTION USING ERRCODE='P9001',MESSAGE='INTEGRITY';
   END IF;
   ptr:=hit.chunk_id;
   width:=hit.span;
   RETURN NEXT;
 END LOOP;
END$$;
REVOKE ALL ON FUNCTION term_search(text,text,text[],int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION term_search(text,text,text[],int) TO pcre_app;
-- Read without task context. Keep location and original retrieval in separate
-- statements, but only one client round trip. Invoker RLS applies both times.
CREATE FUNCTION read_unscoped_record(rec text) RETURNS SETOF original
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp
 SET plan_cache_mode=force_generic_plan ROWS 1 AS $$
DECLARE lib text; item original;
BEGIN
 INSERT INTO audit(action) VALUES('read');
 SELECT o.l INTO lib FROM original o WHERE o.r=rec;
 IF lib IS NOT NULL THEN
   PERFORM pg_advisory_xact_lock_shared(hashtextextended(lib,0));
   SELECT * INTO item FROM original o WHERE o.r=rec AND o.l=lib AND o.origin NOT LIKE 'pcre-archive/%';
 END IF;
 IF item.r IS NULL THEN RAISE EXCEPTION USING ERRCODE='P9002',MESSAGE='NOT_FOUND'; END IF;
 IF encode(sha256(convert_to(item.body,'UTF8')),'hex')<>item.digest THEN
   RAISE EXCEPTION USING ERRCODE='P9001',MESSAGE='INTEGRITY';
 END IF;
 RETURN NEXT item;
END$$;
REVOKE ALL ON FUNCTION read_unscoped_record(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_unscoped_record(text) TO pcre_app;
`;
