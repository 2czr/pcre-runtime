import { Pool } from 'pg';
export declare function backup(owner: Pool): Promise<{
    payload: string;
    checksum: string;
}>;
export declare function restore(owner: Pool, archive: {
    payload: string;
    checksum: string;
}): Promise<{
    records: number;
    grants: number;
}>;
