import type { PoolClient } from 'pg'
import { id, parseId } from './identities.js'
import { digest } from './retrieval.js'

// New events and exact replays only. Corrections still use the full lineage path.
// Session identity, project and permissions are resolved after the library lock.
export const archiveSQL = `
CREATE FUNCTION archive_event(lib text,proj text,task_name text,kind text,event_name text,
  payload text,expected text,rec text,knowledge text,ver text,src text,chunk_ids text[],parts text[])
RETURNS TABLE(record_id text,version_id text,source_id text,checksum text,replayed boolean)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE target library; item original; task_key text; trace_key text; origin_key text; event_key text;
BEGIN
 INSERT INTO audit(action) VALUES('archive');
 PERFORM pg_advisory_xact_lock_shared(hashtextextended(lib,0));
 SELECT b.* INTO target FROM library b WHERE b.l=lib AND b.project=proj AND b.state='ready'
    AND allowed(b.l,'read') AND allowed(b.l,'write');
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P9002',MESSAGE='NOT_FOUND'; END IF;
 trace_key:='['||to_json(proj)::text||','||to_json(task_name)::text||']';
 task_key:=encode(sha256(convert_to('['||to_json(session_user::text)::text||','||
   substr(trace_key,2),'UTF8')),'hex');
 trace_key:=encode(sha256(convert_to(trace_key,'UTF8')),'hex');
 origin_key:='pcre-archive/'||kind||'/'||task_key;
 event_key:=encode(sha256(convert_to(origin_key||'/'||event_name,'UTF8')),'hex');
 INSERT INTO original(r,h,p,l,k,v,s,event,body,digest,origin,parent,valid_from,valid_until)
 VALUES(rec,target.h,target.p,lib,knowledge,ver,src,event_key,payload,expected,origin_key,NULL,now(),NULL)
 ON CONFLICT(h,l,event) DO NOTHING;
 replayed:=NOT FOUND;
 IF NOT replayed THEN
   INSERT INTO chunk(c,h,p,l,r,k,v,s,position,part)
   SELECT x.c,target.h,target.p,lib,rec,knowledge,ver,src,(x.n-1)*96,x.part
   FROM unnest(chunk_ids,parts) WITH ORDINALITY AS x(c,part,n);
 END IF;
 -- Use a new statement after ON CONFLICT waits for a concurrent writer.
 SELECT o.* INTO item FROM original o WHERE o.l=lib AND o.event=event_key;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P9002',MESSAGE='NOT_FOUND'; END IF;
 IF encode(sha256(convert_to(item.body,'UTF8')),'hex')<>item.digest THEN
   RAISE EXCEPTION USING ERRCODE='P9001',MESSAGE='INTEGRITY';
 END IF;
 IF replayed AND (item.digest<>expected OR item.origin<>origin_key OR item.parent IS NOT NULL
    OR item.valid_until IS NOT NULL OR EXISTS(SELECT FROM edge e WHERE e.r=item.r)) THEN
    RAISE EXCEPTION USING ERRCODE='P9003',MESSAGE='EVENT_CONFLICT';
 END IF;
 IF item.body COLLATE "C"<>payload OR item.origin<>origin_key OR item.digest<>expected
    OR (NOT replayed AND item.r<>rec) THEN
    RAISE EXCEPTION USING ERRCODE='P9004',MESSAGE='ARCHIVE_MISMATCH';
 END IF;
 INSERT INTO audit(action,subject) VALUES('task:'||trace_key,
   json_build_object('stage','archive','role',kind,'record',item.r,'version',item.v,
     'replayed',replayed,'verified',true)::text);
 RETURN QUERY SELECT item.r,item.v,item.s,item.digest,replayed;
END$$;
REVOKE ALL ON FUNCTION archive_event(text,text,text,text,text,text,text,text,text,text,text,text[],text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION archive_event(text,text,text,text,text,text,text,text,text,text,text,text[],text[]) TO pcre_app;
`

export function splitChunks(body:string,prior=new Map<number,string>()){
  const letters=Array.from(body)
  const ids:string[]=[], parts:string[]=[]
  for(let offset=0;offset<letters.length;offset+=96){
    ids.push(prior.get(offset)??id('chunk'))
    parts.push(letters.slice(offset,offset+112).join(''))
  }
  return {ids,parts}
}

export async function archiveEvent(client:PoolClient,x:{
  library:string;project:string;task:string;role:string;event:string;body:string
}){
  const l=parseId('library',x.library)
  const {ids,parts}=splitChunks(x.body)
  const {rows:[row]}=await client.query(
    'SELECT * FROM archive_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
    [l,x.project,x.task,x.role,x.event,x.body,digest(x.body),id('record'),id('knowledge'),
     id('version'),id('source'),ids,parts])
  return {record:row.record_id,replayed:row.replayed,version:row.version_id,
    digest:row.checksum,verified:true,...(x.role==='tool'?{source:row.source_id}:{})}
}
