import { z } from 'zod';
import type { PoolClient } from 'pg';
export declare const lookupSchema: z.ZodObject<{
    subjectType: z.ZodString;
    field: z.ZodString;
    kind: z.ZodDefault<z.ZodEnum<{
        literal: "literal";
        identifier: "identifier";
    }>>;
}, z.core.$strict>;
type Contract = z.infer<typeof lookupSchema>;
type RecordRow = {
    r: string;
    v: string;
    s: string;
    l: string;
    body: string;
    digest: string;
};
type State = 'ready' | 'unresolved' | 'ambiguous' | 'budget';
type Check = {
    state: State;
    subject: string;
    field: string;
    expression: string;
    matches: RecordRow[];
    counts: {
        searches: number;
        initialHits: number;
        verificationQueries: number;
        originalsRead: number;
        fallback: number;
        recoveredOutsideTopK: number;
    };
};
export declare function verifyLookup(c: PoolClient, contract: Contract, question: string, libraries: string[], initial: string[], verify: (row: RecordRow) => RecordRow): Promise<Check>;
export declare function renderLookup(check: Check, parts: {
    role: string;
    text: string;
    record?: string;
    compression?: string;
}[], available: number, evidenceBudget?: number): {
    state: State;
    text: string;
    citations: never[];
    injectedTokens: number;
    counts: {
        searches: number;
        initialHits: number;
        verificationQueries: number;
        originalsRead: number;
        fallback: number;
        recoveredOutsideTopK: number;
    };
} | {
    state: "ready";
    text: string;
    counts: {
        searches: number;
        initialHits: number;
        verificationQueries: number;
        originalsRead: number;
        fallback: number;
        recoveredOutsideTopK: number;
    };
    injectedTokens: number;
    citations: {
        ref: string;
        record: string;
        source: string;
        version: string;
        digest: string;
    }[];
};
export {};
