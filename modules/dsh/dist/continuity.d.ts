import type { Client } from '../../sdk/dist/index.js';
export declare const taskId: (id: string) => string;
export declare const recoveryRequest: (text: string) => boolean;
export declare function recover(client: Client, project: string, library: string, task: string, budget: number, prior: any[]): Promise<{
    receipt: {
        library: string;
        generation: any;
        mode: string;
    };
    text: string;
}>;
type Binding = {
    project: string;
    library: string;
    task: string;
};
type Action = {
    id: string;
    name: string;
    args: unknown;
};
type Result = {
    id: string;
    output: unknown;
};
export declare function writeToolResults(client: Client, binding: Binding, approved: string[], calls: Action[], results: Result[], onReceipt?: (value: ToolHandle) => void): Promise<void>;
export declare function priorTools(client: Client, binding: Binding, allowed: readonly string[] | undefined, input: any[], index: number, current: string, responses: boolean, settled?: readonly ToolHandle[]): Promise<{
    input: any[];
    receipt?: undefined;
} | {
    input: any[];
    receipt: {
        library: string;
        rows: any[];
    };
}>;
export declare function envelopeCost(client: Client): Promise<(value: unknown) => number>;
export type ToolHandle = Binding & {
    record: string;
    version: string;
    source: string;
    digest: string;
    name: string;
    id: string;
    argumentsDigest: string;
};
export declare function toolMarker(h: ToolHandle): string;
export declare function readToolResult(client: Client, handle: ToolHandle): Promise<any>;
export {};
