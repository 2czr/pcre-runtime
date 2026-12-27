export declare class Client {
    private url;
    private key;
    private readonly port;
    constructor(url: string, key: string);
    call(data: unknown, onTimings?: (t: Record<string, number>) => void): Promise<any>;
}
export declare function local(): Client;
export { orderCount, verifiedCount, type CountConfig, type CountRequest, type CountResult } from './count.js';
