import { AsyncLocalStorage } from 'node:async_hooks';
// Each slot holds at most one projection. It may only be used after
// PostgreSQL has checked the current RLS-visible row versions.
class FrameSlot {
    frame;
    timer;
    remember(frame) {
        clearTimeout(this.timer);
        this.frame = frame;
        if (frame)
            this.timer = setTimeout(() => {
                this.frame = undefined;
            }, 30000).unref();
    }
}
export class DerivedCache {
    // Large frames exceed the 1024-piece cap. Retain one bounded ranking
    // without original text. Always fetch fresh originals under current RLS.
    ranking;
    expires;
    lookupRanking(key) {
        const entry = this.ranking;
        return entry && entry.key === key && entry.until > Date.now() ? entry : undefined;
    }
    rememberRanking(entry) {
        clearTimeout(this.expires);
        this.ranking = undefined;
        if (entry.matches.length > 256 || !entry.stamp)
            return;
        this.ranking = { ...entry, matches: structuredClone(entry.matches), until: Date.now() + 30000 };
        this.expires = setTimeout(() => { this.ranking = undefined; }, 30000).unref();
    }
    ordinary = new FrameSlot();
    delivery = new FrameSlot();
    sizes = new Map();
    vectors = new Map();
}
export const activeCache = new AsyncLocalStorage();
