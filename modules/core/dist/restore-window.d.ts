import type { PoolClient } from 'pg';
import { z } from 'zod';
export declare const restoreWindow: z.ZodObject<{
    op: z.ZodLiteral<"restoreWindow">;
    project: z.ZodString;
    library: z.ZodString;
    task: z.ZodString;
    budget: z.ZodInt;
    records: z.ZodOptional<z.ZodArray<z.ZodString>>;
}, z.core.$strict>;
export declare function readWindow(c: PoolClient, x: z.infer<typeof restoreWindow>, reject: (status: number, message: string) => never): Promise<{
    generation: any;
    rows: any;
    used: number;
}>;
export declare const historyReceipt: z.ZodObject<{
    library: z.ZodString;
    generation: z.ZodInt;
    mode: z.ZodEnum<{
        restore: "restore";
        plan: "plan";
    }>;
}, z.core.$strict>;
export declare function confirmHistory(c: PoolClient, project: string, task: string, receipt: z.infer<typeof historyReceipt>): Promise<any>;
