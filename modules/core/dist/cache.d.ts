import { AsyncLocalStorage } from 'node:async_hooks';
declare class FrameSlot {
    frame?: {
        key: string;
        stamp: string;
        until: number;
        items: any[][];
        scores: Map<string, number[]>;
    };
    private timer?;
    remember(frame: FrameSlot['frame']): void;
}
type Ranking = {
    key: string;
    stamp: string;
    until: number;
    candidates: number;
    matches: [string, {
        score: number;
        c: string;
        channels: string[];
    }][];
};
export declare class DerivedCache {
    private ranking?;
    private expires?;
    lookupRanking(key: string): Ranking | undefined;
    rememberRanking(entry: Omit<Ranking, 'until'>): void;
    private readonly fields;
    private fieldExpiry?;
    private scheduleFieldExpiry;
    lookupFields(key: string): Ranking | undefined;
    rememberFields(entry: Omit<Ranking, 'until'>): void;
    readonly ordinary: FrameSlot;
    readonly delivery: FrameSlot;
    sizes: Map<string, number>;
    vectors: Map<string, number[]>;
}
export declare const activeCache: AsyncLocalStorage<DerivedCache>;
export {};
