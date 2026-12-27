import type { PoolClient } from 'pg';
export declare const archiveSQL = "\nCREATE FUNCTION archive_event(lib text,proj text,task_name text,kind text,event_name text,\n  payload text,expected text,rec text,knowledge text,ver text,src text,chunk_ids text[],parts text[])\nRETURNS TABLE(record_id text,version_id text,source_id text,checksum text,replayed boolean)\nLANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp AS $$\nDECLARE target library; item original; task_key text; trace_key text; origin_key text; event_key text;\nBEGIN\n INSERT INTO audit(action) VALUES('archive');\n PERFORM pg_advisory_xact_lock_shared(hashtextextended(lib,0));\n SELECT b.* INTO target FROM library b WHERE b.l=lib AND b.project=proj AND b.state='ready'\n    AND allowed(b.l,'read') AND allowed(b.l,'write');\n IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P9002',MESSAGE='NOT_FOUND'; END IF;\n trace_key:='['||to_json(proj)::text||','||to_json(task_name)::text||']';\n task_key:=encode(sha256(convert_to('['||to_json(session_user::text)::text||','||\n   substr(trace_key,2),'UTF8')),'hex');\n trace_key:=encode(sha256(convert_to(trace_key,'UTF8')),'hex');\n origin_key:='pcre-archive/'||kind||'/'||task_key;\n event_key:=encode(sha256(convert_to(origin_key||'/'||event_name,'UTF8')),'hex');\n INSERT INTO original(r,h,p,l,k,v,s,event,body,digest,origin,parent,valid_from,valid_until)\n VALUES(rec,target.h,target.p,lib,knowledge,ver,src,event_key,payload,expected,origin_key,NULL,now(),NULL)\n ON CONFLICT(h,l,event) DO NOTHING;\n replayed:=NOT FOUND;\n IF NOT replayed THEN\n   INSERT INTO chunk(c,h,p,l,r,k,v,s,position,part)\n   SELECT x.c,target.h,target.p,lib,rec,knowledge,ver,src,(x.n-1)*96,x.part\n   FROM unnest(chunk_ids,parts) WITH ORDINALITY AS x(c,part,n);\n END IF;\n -- Use a new statement after ON CONFLICT waits for a concurrent writer.\n SELECT o.* INTO item FROM original o WHERE o.l=lib AND o.event=event_key;\n IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P9002',MESSAGE='NOT_FOUND'; END IF;\n IF encode(sha256(convert_to(item.body,'UTF8')),'hex')<>item.digest THEN\n   RAISE EXCEPTION USING ERRCODE='P9001',MESSAGE='INTEGRITY';\n END IF;\n IF replayed AND (item.digest<>expected OR item.origin<>origin_key OR item.parent IS NOT NULL\n    OR item.valid_until IS NOT NULL OR EXISTS(SELECT FROM edge e WHERE e.r=item.r)) THEN\n    RAISE EXCEPTION USING ERRCODE='P9003',MESSAGE='EVENT_CONFLICT';\n END IF;\n IF item.body COLLATE \"C\"<>payload OR item.origin<>origin_key OR item.digest<>expected\n    OR (NOT replayed AND item.r<>rec) THEN\n    RAISE EXCEPTION USING ERRCODE='P9004',MESSAGE='ARCHIVE_MISMATCH';\n END IF;\n INSERT INTO audit(action,subject) VALUES('task:'||trace_key,\n   json_build_object('stage','archive','role',kind,'record',item.r,'version',item.v,\n     'replayed',replayed,'verified',true)::text);\n RETURN QUERY SELECT item.r,item.v,item.s,item.digest,replayed;\nEND$$;\nREVOKE ALL ON FUNCTION archive_event(text,text,text,text,text,text,text,text,text,text,text,text[],text[]) FROM PUBLIC;\nGRANT EXECUTE ON FUNCTION archive_event(text,text,text,text,text,text,text,text,text,text,text,text[],text[]) TO pcre_app;\n";
export declare function splitChunks(body: string, prior?: Map<number, string>): {
    ids: string[];
    parts: string[];
};
export declare function archiveEvent(client: PoolClient, x: {
    library: string;
    project: string;
    task: string;
    role: string;
    event: string;
    body: string;
}): Promise<{
    source?: any;
    record: any;
    replayed: any;
    version: any;
    digest: any;
    verified: boolean;
}>;
