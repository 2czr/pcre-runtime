import { z } from 'zod';
export declare const vocabulary: z.ZodObject<{
    subjects: z.ZodDefault<z.ZodArray<z.ZodTuple<[z.ZodString, z.ZodString], null>>>;
    fields: z.ZodDefault<z.ZodArray<z.ZodTuple<[z.ZodString, z.ZodString], null>>>;
}, z.core.$strict>;
export type Vocabulary = z.infer<typeof vocabulary>;
export declare function resolveQuestion(current: string, prior: string[], aliases?: Vocabulary): string | null;
