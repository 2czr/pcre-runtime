import { z } from 'zod';
import type { PoolClient } from 'pg';
export declare const governanceSQL = "\nALTER TABLE library \n ADD FOREIGN KEY(h,placement) REFERENCES partition(h,p);\nALTER TABLE partition ADD COLUMN floor_tokens int DEFAULT 0 NOT NULL,ADD COLUMN threshold int DEFAULT 2048 NOT NULL;\nCREATE TABLE policy_history(p text REFERENCES partition,revision int, snapshot jsonb NOT NULL, PRIMARY KEY(p,revision));\n-- pg_restore starts with an empty search_path. Resolve the audit table here.\nCREATE FUNCTION record_policy() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$\nBEGIN\n INSERT INTO policy_history VALUES(NEW.p,NEW.revision,to_jsonb(NEW)) ON CONFLICT DO NOTHING;\n RETURN NEW;\nEND$$;\nCREATE TRIGGER remember AFTER INSERT OR UPDATE ON partition FOR EACH ROW EXECUTE FUNCTION record_policy();\nCREATE FUNCTION settings(lib text) RETURNS TABLE(assigned text,cap int,priority int,floor_tokens int,threshold int,revision int)\nLANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$\n SELECT d.p,d.cap,d.priority,d.floor_tokens,d.threshold,d.revision FROM library b JOIN partition d ON d.p=coalesce(b.placement,b.p)\n WHERE b.l=lib AND allowed(lib,'read')\n$$;\nREVOKE ALL ON FUNCTION settings(text) FROM PUBLIC;\nGRANT EXECUTE ON FUNCTION settings(text) TO pcre_app;\nALTER TABLE original ADD COLUMN parent text, ADD COLUMN valid_from timestamptz NOT NULL DEFAULT now(), ADD COLUMN valid_until timestamptz,\n ADD COLUMN deleted boolean NOT NULL DEFAULT false,\n ADD FOREIGN KEY(h,p,l,parent) REFERENCES original(h,p,l,r),\n ADD CHECK(valid_until IS NULL OR valid_until>valid_from);\nCREATE UNIQUE INDEX one_successor ON original(parent) WHERE parent IS NOT NULL;\nCREATE FUNCTION visible(rec text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$\n SELECT EXISTS(SELECT FROM original WHERE r=rec AND NOT deleted AND allowed(l,'read'))\n$$;\nCREATE FUNCTION toggle_record(rec text,hidden boolean,lib text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$\nBEGIN\n UPDATE original SET deleted=hidden WHERE l=lib AND r=rec AND allowed(l,'read') AND allowed(l,CASE WHEN hidden THEN 'delete' ELSE 'restore' END);\n RETURN FOUND;\nEND$$;\nREVOKE ALL ON FUNCTION visible(text),toggle_record(text,boolean,text) FROM PUBLIC;\nGRANT EXECUTE ON FUNCTION visible(text),toggle_record(text,boolean,text) TO pcre_app;\nALTER POLICY view ON original USING(allowed(l,'read') AND NOT deleted);\nALTER POLICY view ON chunk USING(allowed(l,'read') AND allowed(l,'retrieve') AND visible(r));\nALTER POLICY view ON edge USING(allowed(l,'read') AND allowed(l,'retrieve') AND visible(r) AND visible(target));\nREVOKE INSERT ON original FROM pcre_app;\nGRANT INSERT(r,h,p,l,k,v,s,event,body,digest,origin,parent,valid_from,valid_until) ON original TO pcre_app;\nCREATE TABLE compression_log(r text REFERENCES original,method text NOT NULL, digest text NOT NULL, tokens int NOT NULL, who name DEFAULT session_user, at timestamptz DEFAULT now());\nGRANT INSERT(r,method,digest,tokens) ON compression_log TO pcre_app;\nCREATE ROLE pcre_manage_partition NOLOGIN NOSUPERUSER NOBYPASSRLS;\nCREATE ROLE pcre_manage_policy NOLOGIN NOSUPERUSER NOBYPASSRLS;\nCREATE ROLE pcre_management NOLOGIN NOSUPERUSER NOBYPASSRLS IN ROLE pcre_manage_partition,pcre_manage_policy;\nGRANT SELECT ON harness,principal,partition,policy_history,library,original,access_rule,audit,chunk TO pcre_management;\nGRANT INSERT,UPDATE ON partition,harness,library,access_rule TO pcre_management;\nGRANT INSERT ON audit,policy_history,chunk TO pcre_management;\nGRANT DELETE ON access_rule,chunk TO pcre_management;\nCREATE POLICY control_library ON library TO pcre_management USING(true) WITH CHECK(true);\nCREATE POLICY control_original ON original FOR SELECT TO pcre_management USING(true);\nCREATE POLICY control_chunks ON chunk TO pcre_management USING(true) WITH CHECK(true);\n";
export declare const operations: readonly [z.ZodObject<{
    op: z.ZodLiteral<"harness">;
    harness: z.ZodString;
}, z.core.$strict>, z.ZodObject<{
    op: z.ZodLiteral<"history">;
    harness: z.ZodString;
}, z.core.$strict>, z.ZodObject<{
    expected: z.ZodInt;
    enabled: z.ZodBoolean;
    cap: z.ZodInt;
    floor: z.ZodInt;
    threshold: z.ZodInt;
    priority: z.ZodInt;
    parent: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    harness: z.ZodString;
    name: z.ZodString;
    op: z.ZodLiteral<"partition">;
}, z.core.$strict>, z.ZodObject<{
    expected: z.ZodInt;
    revision: z.ZodInt;
    harness: z.ZodString;
    name: z.ZodString;
    op: z.ZodLiteral<"rollback">;
}, z.core.$strict>, z.ZodObject<{
    libraries: z.ZodArray<z.ZodString>;
    harness: z.ZodString;
    name: z.ZodString;
    op: z.ZodLiteral<"move">;
}, z.core.$strict>, z.ZodObject<{
    op: z.ZodLiteral<"inventory">;
    harness: z.ZodString;
}, z.core.$strict>];
export declare function govern(c: PoolClient, x: z.infer<(typeof operations)[number]>): Promise<any>;
