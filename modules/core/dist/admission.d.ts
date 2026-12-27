export declare function fieldRequest(query: string): import("./attributes.js").Attributes | {
    label: string;
    owner: string;
    env: string;
    tool: boolean;
} | undefined;
type Request = NonNullable<ReturnType<typeof fieldRequest>>;
type Row = {
    r: string;
    body: string;
    origin: string;
};
export declare function qualify<T extends Row>(request: Request, rows: T[], limit: number): {
    pointer: undefined;
    kind: string;
    rows: T[];
    missing: string[];
    conflicts: {
        key: string;
        records: string[];
    }[];
} | {
    kind: string;
    rows: T[];
    pointer?: undefined;
} | {
    kind: string;
    rows: T[];
    pointer: {
        row: T;
        path: string;
    } | undefined;
};
export declare function usage(rows: Row[], limit: number): {
    checked: number;
    originalTokens: number;
    extraRows: number;
    extraTokens: number;
};
export {};
