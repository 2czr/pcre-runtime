import type { Client } from './index.js';
/** Format LF-separated fields for a trusted host. Never infer the selector from a draft. */
export declare function orderCount(text: string, field: string): string;
export interface CountConfig {
    project: string;
    task: string;
    library: string;
    ruleHash: string;
    field: string;
    allow: readonly string[];
    /** Host must authorize this source. Return UTF-8 bytes produced by JSON.stringify. */
    read: (source: string) => Buffer | Promise<Buffer>;
}
export interface CountRequest {
    event: string;
    source: string;
    expectedDigest: string;
    parent?: string;
}
export interface CountResult {
    text: string;
    draftStatus: 'omitted' | 'matched' | 'corrected';
    evidence: {
        project: string;
        task: string;
        ruleHash: string;
        field: string;
        source: string;
        sha256: string;
        record: string;
        version: string;
    };
}
/** For a single approved counter. The optional model draft is used only for comparison. */
export declare function verifiedCount(client: Pick<Client, 'call'>, config: CountConfig): ({ event, source, expectedDigest, parent }: CountRequest, modelText?: string) => Promise<CountResult>;
