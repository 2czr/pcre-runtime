export declare class Monitor {
    private receiver?;
    private durations;
    private data;
    constructor(receiver?: string | undefined);
    observe(status: number, ms: number, output: any): void;
    tokenCache(hit: boolean): void;
    label(matches: boolean): void;
    snapshot(): {
        samples: number;
        p50: number;
        p99: number;
        p95: number;
        recall: number | null;
        requests: number;
        errors: number;
        denied: number;
        searches: number;
        empty: number;
        budgetUsed: number;
        budgetAvailable: number;
        overBudget: number;
        cacheHits: number;
        cacheMisses: number;
        labeled: number;
        correct: number;
        alerts: number;
        deliveryErrors: number;
    };
}
