import type { Client } from '../../sdk/dist/index.js';
import { type ToolHandle } from './continuity.js';
type Binding = {
    archiveTools?: readonly string[];
    transientTools?: readonly string[];
    settledTools?: readonly ToolHandle[];
    onToolReceipt?: (receipt: ToolHandle) => void;
    project: string;
    library: string;
    thread: string;
    window: number;
    reserve: number;
    turns: readonly string[];
    evidenceBudget?: number;
    managedNamespaces?: readonly {
        name: string;
        type: 'namespace';
        tools: readonly any[];
    }[];
};
export declare function projectResponses(body: Record<string, any>, client: Client, binding: Binding): Promise<Record<string, any>>;
export {};
