export type Fact = {
    name: string;
    key: string;
    joined?: boolean;
};
export type Attributes = {
    facts: Fact[];
    requireConstraint: boolean;
};
export declare function attributes(query: string): Attributes | undefined;
export declare const compact: (s: string) => string;
export declare function factIdentity(fact: Fact, value: string): string;
export declare function valuesFor(body: string, fact: Fact, constraints?: Set<string>): Set<string>;
export declare const factLabel: (f: Fact) => string;
type Chunk = {
    r: string;
    c: string;
    part: string;
    brief?: unknown;
};
export declare function spokenRequest(query: string, docs: Chunk[]): Attributes | undefined;
export declare function keywordRequest(query: string, docs: Chunk[]): Attributes | undefined;
export declare function locateFacts(facts: Fact[], docs: Chunk[]): Map<string, string>;
export declare function qualifyAttributes<T extends {
    r: string;
    body: string;
}>(request: Attributes, rows: T[], limit: number): {
    kind: string;
    rows: T[];
    missing: string[];
    conflicts: {
        key: string;
        records: string[];
    }[];
};
export {};
