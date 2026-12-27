import { z } from 'zod';
export declare const kinds: readonly ["harness", "partition", "library", "knowledge", "record", "chunk", "version", "source"];
export type Kind = (typeof kinds)[number];
export declare const id: (kind: Kind) => string;
export declare const parseId: (kind: Kind, s: string) => string;
export declare const verbs: readonly ["read", "write", "retrieve", "inject", "compress", "cross_reference", "delete", "restore", "manage_partition", "manage_policy"];
export type Principal = {
    login: string;
    password: string;
    harness: string;
    agent: string;
};
export declare const scope: z.ZodString;
export declare const partitions: {
    name: string;
    priority: number;
    compressible: boolean;
}[];
