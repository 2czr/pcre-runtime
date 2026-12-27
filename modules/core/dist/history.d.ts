import { type Vocabulary } from './dialogue.js';
type Request = {
    query: string;
    current: string;
    previous?: string;
    priorTurns?: string[];
    supplied?: string[];
    delivery?: {
        history: string;
    };
    needs?: string[];
    lookup?: unknown;
};
export declare function planHistory(x: Request, aliases?: Vocabulary): {
    reason: string;
    skip: boolean;
    clarification?: undefined;
    field?: undefined;
    query?: undefined;
    covered?: undefined;
} | {
    reason: string;
    skip: boolean;
    clarification: string;
    field?: undefined;
    query?: undefined;
    covered?: undefined;
} | {
    reason: string;
    skip: boolean;
    field: import("./attributes.js").Attributes | {
        label: string;
        owner: string;
        env: string;
        tool: boolean;
    } | undefined;
    query: string;
    clarification?: undefined;
    covered?: undefined;
} | {
    reason: string;
    skip: boolean;
    query: string;
    covered: string[];
    field: {
        facts: import("./attributes.js").Fact[];
        requireConstraint: boolean;
    };
    clarification?: undefined;
};
export type Advisor = (query: string, signal: AbortSignal) => Promise<{
    history: boolean;
    input?: number;
    output?: number;
    cost?: number;
}>;
export declare function advise(advisor: Advisor | undefined, query: string, skip: boolean, timeout: number): Promise<{
    state: string;
    calls: number;
    input?: undefined;
    output?: undefined;
    cost?: undefined;
} | {
    state: string;
    calls: number;
    input: number | null;
    output: number | null;
    cost: number | null;
}>;
export {};
