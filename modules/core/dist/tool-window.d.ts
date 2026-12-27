import { z } from 'zod';
import type { PoolClient } from 'pg';
export declare const toolReceipt: z.ZodObject<{
    library: z.ZodString;
    rows: z.ZodArray<z.ZodObject<{
        event: z.ZodString;
        digest: z.ZodString;
        name: z.ZodString;
        record: z.ZodString;
        version: z.ZodString;
        source: z.ZodString;
        folded: z.ZodOptional<z.ZodBoolean>;
    }, z.core.$strict>>;
}, z.core.$strict>;
export declare const toolWindow: z.ZodObject<{
    op: z.ZodLiteral<"toolWindow">;
    project: z.ZodString;
    task: z.ZodString;
    library: z.ZodString;
    current: z.ZodString;
    rows: z.ZodArray<z.ZodObject<{
        event: z.ZodString;
        digest: z.ZodString;
        name: z.ZodString;
        settled: z.ZodOptional<z.ZodObject<{
            record: z.ZodString;
            version: z.ZodString;
            source: z.ZodString;
        }, z.core.$strict>>;
    }, z.core.$strict>>;
}, z.core.$strict>;
export declare function projectTools(c: PoolClient, x: z.infer<typeof toolWindow>): Promise<{
    rows: ({
        proof: {
            name: string;
            event: string;
            digest: string;
            record: any;
            version: any;
            source: any;
        };
        offload: boolean;
        fold?: undefined;
    } | {
        proof: {
            name: string;
            event: string;
            digest: string;
            record: any;
            version: any;
            source: any;
        };
        fold: {
            text: string;
            offset: number;
            count: number;
            unitHash: string;
        } | undefined;
        offload?: undefined;
    })[];
} | undefined>;
export declare function confirmTools(c: PoolClient, project: string, task: string, receipt: z.infer<typeof toolReceipt>): Promise<boolean>;
