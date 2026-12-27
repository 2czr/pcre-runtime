import type { Client } from '../../sdk/dist/index.js';
import { type ToolHandle } from './continuity.js';
export { taskId } from './continuity.js';
export declare const route = "pcre-deepseek";
type Tool = {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
};
type Options = {
    provider: string;
    sessionId?: string;
    purpose?: string;
    model: string;
    system?: string;
    tools?: Tool[];
    messages: any[];
    maxTokens?: number;
    signal?: AbortSignal;
};
type Config = {
    history?: 'none' | 'search';
    order?: 'control' | 'stable';
    window?: number;
    evidenceBudget?: number;
    reserve?: number;
    tools?: string[];
    archiveLibrary?: string;
    localAudit?: boolean;
    archiveTools?: string[];
    transientTools?: string[];
    settledTools?: readonly ToolHandle[];
    onToolReceipt?: (receipt: ToolHandle) => void;
};
export declare function historyBody(m: any): string | undefined;
export declare function toolEvidence(outputs: unknown[]): string[] | undefined;
export declare function endProjectedTask(client: Client, project: string, library: string, task: string): Promise<any>;
export declare function projectHistory(messages: any[], index: number, client: Client, library: string, project: string, task: string, current: string, cost: (value: unknown) => number, available: number, supplied: string[], delivery?: unknown): Promise<{
    messages: any[];
    generation: any;
}>;
export declare function projectRequest(options: Options, client: Client, config: Config, project: string, lookup?: unknown): Promise<{
    messages: any[];
    system: string | undefined;
    tools: any;
    provider: string;
    maxTokens: number;
    sessionId?: string;
    purpose?: string;
    model: string;
    signal?: AbortSignal;
} | {
    messages: any[];
    provider: string;
    maxTokens: number;
    sessionId?: string;
    purpose?: string;
    model: string;
    system?: string;
    tools?: Tool[];
    signal?: AbortSignal;
}>;
export declare function installDelivery(ctx: any, client: Client, project: string, lookup?: unknown): boolean;
