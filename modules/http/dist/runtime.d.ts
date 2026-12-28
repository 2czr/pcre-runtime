export declare function config(): Promise<any>;
export declare function maintenance(action: 'init' | 'backup' | 'restore', file?: string): Promise<{
    backup: boolean;
    config?: undefined;
    restored?: undefined;
    grants?: undefined;
} | {
    config: string;
    restored: boolean;
    grants: number;
    backup?: undefined;
}>;
export declare function importBeta(file: string, login: string, library: string): Promise<{
    imported: number;
    total: number;
}>;
export declare function policyBindings(users: any[], input: unknown): any[];
export declare function start(cfg: any, check?: boolean): Promise<string | {
    ok: boolean;
    accounts: number;
    control: boolean;
}>;
