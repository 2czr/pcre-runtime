export declare const tokens: (s: string, observe?: (hit: boolean) => void) => number;
export declare function compress(body: string, query: string, level: 1 | 2): {
    original: number;
    hash: string;
    method: string;
    text: string;
    used: number;
};
export declare function conflicts(rows: any[]): {
    key: any;
    records: any[];
}[];
type Part = {
    role: string;
    text: string;
    record?: string;
    source?: string;
    version?: string;
    compression?: string;
};
export declare function workspace(x: {
    current: string;
    query: string;
    shared?: string;
    window: number;
    evidenceBudget?: number;
    overhead: number;
    reserve: number;
    task?: string;
    needs?: string[];
}, hits: any[], policies: any[], observe?: (hit: boolean) => void): {
    compressed: {
        record: string;
        method: string;
        text: string;
        used: number;
        hash: string;
    }[];
    output: {
        task: string | undefined;
        parts: Part[];
        omitted: string[];
        prefix: string;
        gaps: string[];
        conflicts: {
            key: any;
            records: any[];
        }[];
        usage: {
            available: number;
            used: number;
            evidenceTokens: number;
            partitions: {
                [k: string]: number;
            };
        };
    };
} | null;
export {};
