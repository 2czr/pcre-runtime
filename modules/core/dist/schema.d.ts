import { Pool } from 'pg';
import { type Principal } from './identities.js';
export * from './identities.js';
export declare const schema: string;
export declare function createController(owner: Pool, password: string): Promise<void>;
export declare function bootstrap(owner: Pool, users: Principal[]): Promise<void>;
export declare function provision(owner: Pool, users: Principal[], initialize?: boolean): Promise<void>;
