import type { PoolClient } from 'pg';
import { z } from 'zod';
declare const projectPolicy: z.ZodObject<{
    project: z.ZodString;
    aliases: z.ZodOptional<z.ZodObject<{
        subjects: z.ZodDefault<z.ZodArray<z.ZodTuple<[z.ZodString, z.ZodString], null>>>;
        fields: z.ZodDefault<z.ZodArray<z.ZodTuple<[z.ZodString, z.ZodString], null>>>;
    }, z.core.$strict>>;
    knowledgeLibraries: z.ZodDefault<z.ZodArray<z.ZodString>>;
    requireRules: z.ZodDefault<z.ZodBoolean>;
    rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
        record: z.ZodString;
        digest: z.ZodString;
    }, z.core.$strict>>>;
    tools: z.ZodDefault<z.ZodArray<z.ZodObject<{
        record: z.ZodString;
        digest: z.ZodString;
        name: z.ZodString;
    }, z.core.$strict>>>;
}, z.core.$strict>;
export declare const prefixPolicies: z.ZodArray<z.ZodObject<{
    project: z.ZodString;
    aliases: z.ZodOptional<z.ZodObject<{
        subjects: z.ZodDefault<z.ZodArray<z.ZodTuple<[z.ZodString, z.ZodString], null>>>;
        fields: z.ZodDefault<z.ZodArray<z.ZodTuple<[z.ZodString, z.ZodString], null>>>;
    }, z.core.$strict>>;
    knowledgeLibraries: z.ZodDefault<z.ZodArray<z.ZodString>>;
    requireRules: z.ZodDefault<z.ZodBoolean>;
    rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
        record: z.ZodString;
        digest: z.ZodString;
    }, z.core.$strict>>>;
    tools: z.ZodDefault<z.ZodArray<z.ZodObject<{
        record: z.ZodString;
        digest: z.ZodString;
        name: z.ZodString;
    }, z.core.$strict>>>;
}, z.core.$strict>>;
export type PrefixPolicy = z.infer<typeof projectPolicy>;
export declare const deliverySchema: z.ZodObject<{
    order: z.ZodDefault<z.ZodEnum<{
        stable: "stable";
        control: "control";
    }>>;
    history: z.ZodDefault<z.ZodEnum<{
        search: "search";
        none: "none";
    }>>;
    tools: z.ZodDefault<z.ZodArray<z.ZodObject<{
        name: z.ZodString;
        description: z.ZodString;
        parameters: z.ZodRecord<z.ZodString, z.ZodUnknown>;
    }, z.core.$strict>>>;
}, z.core.$strict>;
type Delivery = z.infer<typeof deliverySchema>;
export declare const prefixSQL = "\nCREATE FUNCTION delivery_scope(ids text[]) RETURNS TABLE(lib text,origin_kind text,active_kind text,revision int,cap int,rights text[],role_name text)\nLANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$\n SELECT s.lib,o.name,d.name,s.revision,s.cap,s.rights,a.role\n FROM scoped_permissions() s JOIN library b ON b.l=s.lib\n JOIN partition o ON o.p=b.p AND o.h=b.h\n JOIN partition d ON d.p=s.assigned AND d.h=b.h\n JOIN access_rule a ON a.login=session_user AND a.l=b.l\n WHERE b.l=ANY(ids) AND b.state='ready' AND s.rights @> ARRAY['read','retrieve','inject']::text[]\n ORDER BY s.lib\n$$;\nREVOKE ALL ON FUNCTION delivery_scope(text[]) FROM PUBLIC;\nGRANT EXECUTE ON FUNCTION delivery_scope(text[]) TO pcre_app;\n";
export declare function preparePrefix(c: PoolClient, x: {
    project: string;
    topic?: string;
    task: string;
    delivery: Delivery;
    namedEvidence?: boolean;
}, policy: PrefixPolicy | undefined, verify: (row: any) => any, lockedRoutes?: any[]): Promise<{
    history: any[];
    charged: Record<string, number>;
    stable: {
        system: string;
        tools: {
            name: string;
            description: string;
            parameters: Record<string, unknown>;
        }[];
    };
    key: string | null;
    active: boolean;
    cost: number;
    order: "stable" | "control";
} | null>;
export {};
