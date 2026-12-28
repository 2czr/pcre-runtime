export { backup, restore } from './recovery.js';
import { type Advisor } from './history.js';
import { Monitor } from './monitor.js';
export { prefixPolicies } from './prefix.js';
export { Monitor } from './monitor.js';
import { Pool } from 'pg';
export { compress } from './workspace.js';
import { type Embed } from './retrieval.js';
export { bootstrap, createController, provision, id, parseId } from './schema.js';
export { encoder } from './retrieval.js';
export declare class Fault extends Error {
    status: number;
    constructor(status: number, code: string);
}
export type Timings = Partial<Record<'batchReads' | 'readRows' | 'frameHit' | 'rankingHit' | 'candidates' | 'connect' | 'beginAudit' | 'commit' | 'auditLookup' | 'core' | 'route' | 'frameElapsed' | 'clockMismatch' | 'invalidFrame' | 'invalidRoute' | 'invalidProjection' | 'scan' | 'projection' | 'scanOther' | 'rank' | 'readback' | 'model' | 'verification' | 'assemble' | 'retrieval', number>>;
export declare class Core {
    private app;
    private embed?;
    monitor: Monitor;
    private advisor?;
    private advisorTimeout;
    private readonly cache;
    private readonly policies;
    constructor(app: Pool, embed?: Embed | undefined, monitor?: Monitor, policies?: unknown, advisor?: Advisor | undefined, advisorTimeout?: number);
    execute(input: unknown, t?: Timings): Promise<any>;
    private dispatch;
    importLegacy(library: string, records: {
        id: string;
        text: string;
        digest: string;
    }[]): Promise<{
        record: any;
        replayed: boolean;
    }[]>;
}
export declare function manage(pool: Pool, input: unknown): Promise<any>;
