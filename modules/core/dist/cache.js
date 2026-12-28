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
    // Four most recent field plans per login, never a list per task. Store
    // locators only. A fresh visible database stamp is required on each use.
    fields = new Map();
    fieldExpiry;
    scheduleFieldExpiry() {
        clearTimeout(this.fieldExpiry);
        const now = Date.now();
        for (const [key, value] of this.fields)
            if (value.until <= now)
                this.fields.delete(key);
        if (!this.fields.size)
            return;
        const next = Math.min(...Array.from(this.fields.values(), v => v.until));
        this.fieldExpiry = setTimeout(() => this.scheduleFieldExpiry(), next - now).unref();
    }
    lookupFields(key) {
        const plan = this.fields.get(key);
        if (plan && plan.until > Date.now())
            return plan;
        this.fields.delete(key);
        return undefined;
    }
    rememberFields(entry) {
        this.fields.delete(entry.key);
        if (!entry.stamp || !entry.matches.length || entry.matches.length > 42)
            return;
        if (this.fields.size >= 4)
            this.fields.delete(this.fields.keys().next().value);
        this.fields.set(entry.key, { ...entry, matches: structuredClone(entry.matches), until: Date.now() + 30000 });
        this.scheduleFieldExpiry();
    }
    ordinary = new FrameSlot();
    delivery = new FrameSlot();
    sizes = new Map();
    vectors = new Map();
}
export const activeCache = new AsyncLocalStorage();
