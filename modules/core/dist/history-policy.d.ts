import { z } from 'zod';
import type { PoolClient } from 'pg';
export declare const historySQL = "\nCREATE TABLE history_rule(p text REFERENCES partition, revision int, settings jsonb NOT NULL, PRIMARY KEY(p,revision));\nGRANT SELECT,INSERT ON history_rule TO pcre_management;\nCREATE FUNCTION history_settings(lib text) RETURNS TABLE(revision int,settings jsonb)\n LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$\n SELECT r.revision,r.settings FROM history_rule r JOIN library b ON b.p=r.p\n WHERE b.l=lib AND allowed(lib,'read') ORDER BY r.revision DESC LIMIT 1\n$$;\nREVOKE ALL ON FUNCTION history_settings(text) FROM PUBLIC;\nGRANT EXECUTE ON FUNCTION history_settings(text) TO pcre_app;\nCREATE TABLE history_state(who name DEFAULT session_user,l text REFERENCES library,task text,\n generation int NOT NULL, state jsonb NOT NULL,PRIMARY KEY(who,l,task));\nALTER TABLE history_state ENABLE ROW LEVEL SECURITY;\nALTER TABLE history_state FORCE ROW LEVEL SECURITY;\nCREATE POLICY own_history ON history_state TO pcre_app USING (who=session_user AND allowed(l,'read') AND allowed(l,'retrieve') AND allowed(l,'inject') AND allowed(l,'write'));\nGRANT SELECT,INSERT,UPDATE ON history_state TO pcre_app;\nCREATE INDEX task_audit ON audit(who,action,n);\n";
export declare const ruleCommand: z.ZodObject<{
    op: z.ZodLiteral<"historyPolicy">;
    harness: z.ZodString;
    expected: z.ZodOptional<z.ZodInt>;
    settings: z.ZodOptional<z.ZodObject<{
        high: z.ZodDefault<z.ZodNullable<z.ZodInt>>;
        lowPercent: z.ZodDefault<z.ZodInt>;
        hot: z.ZodDefault<z.ZodInt>;
        batch: z.ZodDefault<z.ZodInt>;
        level: z.ZodDefault<z.ZodInt>;
        relevance: z.ZodDefault<z.ZodInt>;
        importance: z.ZodDefault<z.ZodInt>;
        dependency: z.ZodDefault<z.ZodInt>;
        frequency: z.ZodDefault<z.ZodInt>;
        recency: z.ZodDefault<z.ZodInt>;
        redundancy: z.ZodDefault<z.ZodInt>;
    }, z.core.$strict>>;
    rollback: z.ZodOptional<z.ZodInt>;
}, z.core.$strict>;
export declare function policy(c: PoolClient, x: z.infer<typeof ruleCommand>): Promise<any>;
export declare const planCommand: z.ZodObject<{
    op: z.ZodLiteral<"historyPlan">;
    task: z.ZodString;
    library: z.ZodString;
    project: z.ZodString;
    query: z.ZodString;
    items: z.ZodArray<z.ZodObject<{
        event: z.ZodString;
        role: z.ZodEnum<{
            tool: "tool";
            user: "user";
            assistant: "assistant";
            checkpoint: "checkpoint";
        }>;
        dependsOn: z.ZodDefault<z.ZodArray<z.ZodString>>;
        importance: z.ZodDefault<z.ZodNumber>;
        pending: z.ZodDefault<z.ZodBoolean>;
        body: z.ZodString;
    }, z.core.$strict>>;
    incremental: z.ZodOptional<z.ZodLiteral<true>>;
    expectedGeneration: z.ZodOptional<z.ZodInt>;
    base: z.ZodOptional<z.ZodObject<{
        token: z.ZodUUID;
        generation: z.ZodInt;
        count: z.ZodInt;
    }, z.core.$strict>>;
    current: z.ZodOptional<z.ZodString>;
    supplied: z.ZodDefault<z.ZodArray<z.ZodString>>;
    delivery: z.ZodOptional<z.ZodObject<{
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
    }, z.core.$strict>>;
    available: z.ZodOptional<z.ZodInt>;
    recall: z.ZodDefault<z.ZodArray<z.ZodString>>;
    pinnedTokens: z.ZodDefault<z.ZodInt>;
}, z.core.$strict>;
type Plan = z.infer<typeof planCommand>;
type Features = {
    raw: number;
    words: Set<string>;
    linked: boolean;
    hard: boolean;
    social: boolean;
};
type Frame = {
    scope: string;
    size: number;
    values: Map<string, Features>;
    expires: number;
    timer?: NodeJS.Timeout;
};
export declare function forgetHistoryFeatures(): void;
type Stored = {
    record: string;
    version: string;
    source: string;
    digest: string;
    level: number;
    reads: number;
    derived: string;
    readSincePlan?: boolean;
};
export declare function projectHistory(c: PoolClient, x: Plan, save: (items: {
    event: string;
    body: string;
    source: string;
}[]) => Promise<unknown>, reject: (status: number, msg: string) => never): Promise<{
    frozen: string;
    featuresComputed: number;
    rows: {
        text?: string | undefined;
        derived: string;
        record: string;
        version: string;
        source: string;
        digest: string;
        role: "tool" | "user" | "assistant" | "checkpoint";
        reason: string;
        score: number;
        factors: {
            relevance: number;
            importance: number;
            dependency: number;
            frequency: number;
            recency: number;
            redundancy: number;
        };
        reads: number;
        recalled: boolean;
        raw: number;
        dependencies: string[];
        pending: boolean;
        encoding: {
            offset: number;
            count: number;
            unitHash: string;
        } | undefined;
        level: number;
        used: number;
    }[];
    stage: string;
    generation: number;
    partition: string;
    rule: number;
    revision: number;
    high: number;
    low: number;
    raw: number;
    before: number;
    active: number;
    saved: number;
    triggered: boolean;
    changed: number;
    pending: boolean;
    windowPressure: boolean;
    target: number;
    siblingTokens: number;
    partitionActive: number;
    overBudget: boolean;
    cold: number;
    eligible: number;
    recalled: number;
    prefixChanged: boolean;
} | {
    internalKey: string;
    transfer: {
        token: string | undefined;
        keep: number;
        changed: number[];
        total: number;
        checked: number;
        stateWrite: string;
    };
    frozen: string;
    featuresComputed: number;
    rows: {
        text?: string | undefined;
        derived: string;
        record: string;
        version: string;
        source: string;
        digest: string;
        role: "tool" | "user" | "assistant" | "checkpoint";
        reason: string;
        score: number;
        factors: {
            relevance: number;
            importance: number;
            dependency: number;
            frequency: number;
            recency: number;
            redundancy: number;
        };
        reads: number;
        recalled: boolean;
        raw: number;
        dependencies: string[];
        pending: boolean;
        encoding: {
            offset: number;
            count: number;
            unitHash: string;
        } | undefined;
        level: number;
        used: number;
    }[];
    stage: string;
    generation: number;
    partition: string;
    rule: number;
    revision: number;
    high: number;
    low: number;
    raw: number;
    before: number;
    active: number;
    saved: number;
    triggered: boolean;
    changed: number;
    pending: boolean;
    windowPressure: boolean;
    target: number;
    siblingTokens: number;
    partitionActive: number;
    overBudget: boolean;
    cold: number;
    eligible: number;
    recalled: number;
    prefixChanged: boolean;
}>;
export declare function decideHistory(x: Plan, lib: {
    cap: number;
    threshold: number;
    revision: number;
    assigned: string;
    can_compress: boolean;
}, rule: {
    settings: unknown;
    revision: number;
} | undefined, prior: {
    generation: number;
    state: {
        rows: Stored[];
        pending: boolean;
        rule: number;
        revision: number;
    };
} | undefined, inputs: (Plan['items'][number] & {
    source: string;
})[], originals: Map<string, {
    r: string;
    v: string;
    s: string;
    origin: string;
    body: string;
    digest: string;
    created?: Date;
}>, reject: (status: number, msg: string) => never, siblingTokens?: number, now?: number, frame?: Frame, verifiedCount?: number): {
    frozen: string;
    featuresComputed: number;
    rows: {
        text?: string | undefined;
        derived: string;
        record: string;
        version: string;
        source: string;
        digest: string;
        role: "tool" | "user" | "assistant" | "checkpoint";
        reason: string;
        score: number;
        factors: {
            relevance: number;
            importance: number;
            dependency: number;
            frequency: number;
            recency: number;
            redundancy: number;
        };
        reads: number;
        recalled: boolean;
        raw: number;
        dependencies: string[];
        pending: boolean;
        encoding: {
            offset: number;
            count: number;
            unitHash: string;
        } | undefined;
        level: number;
        used: number;
    }[];
    stage: string;
    generation: number;
    partition: string;
    rule: number;
    revision: number;
    high: number;
    low: number;
    raw: number;
    before: number;
    active: number;
    saved: number;
    triggered: boolean;
    changed: number;
    pending: boolean;
    windowPressure: boolean;
    target: number;
    siblingTokens: number;
    partitionActive: number;
    overBudget: boolean;
    cold: number;
    eligible: number;
    recalled: number;
    prefixChanged: boolean;
};
export {};
