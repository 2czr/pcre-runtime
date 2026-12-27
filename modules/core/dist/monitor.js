export class Monitor {
    receiver;
    durations = [];
    data = {
        requests: 0,
        errors: 0,
        denied: 0,
        searches: 0,
        empty: 0,
        budgetUsed: 0,
        budgetAvailable: 0,
        overBudget: 0,
        cacheHits: 0,
        cacheMisses: 0,
        labeled: 0,
        correct: 0,
        alerts: 0,
        deliveryErrors: 0,
    };
    constructor(receiver) {
        this.receiver = receiver;
        if (receiver) {
            const u = new URL(receiver);
            if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || u.username || u.password)
                throw Error('Local alerts only');
        }
    }
    observe(status, ms, output) {
        const d = this.data;
        d.requests++;
        this.durations.push(ms);
        if (this.durations.length > 1024)
            this.durations.shift();
        if (status >= 400)
            d.errors++;
        if ([401, 403, 404].includes(status))
            d.denied++;
        if (output?.hits) {
            d.searches++;
            if (!output.hits.length)
                d.empty++;
        }
        if (output?.usage) {
            d.budgetUsed += output.usage.used;
            d.budgetAvailable += output.usage.available;
        }
        if (status === 422)
            d.overBudget++;
        if (status === 422 || status >= 500 || ms > 1000) {
            if (this.receiver)
                void fetch(this.receiver, {
                    method: 'POST',
                    redirect: 'error',
                    signal: AbortSignal.timeout(2000),
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ status, ms, at: Date.now() }),
                })
                    .then((r) => {
                    if (r.ok)
                        d.alerts++;
                    else
                        d.deliveryErrors++;
                })
                    .catch(() => d.deliveryErrors++);
        }
    }
    tokenCache(hit) {
        if (hit)
            this.data.cacheHits++;
        else
            this.data.cacheMisses++;
    }
    label(matches) {
        this.data.labeled++;
        if (matches)
            this.data.correct++;
    }
    snapshot() {
        const sorted = [...this.durations].sort((a, b) => a - b);
        return {
            ...this.data,
            samples: sorted.length,
            p50: sorted[Math.ceil(sorted.length * 0.5) - 1] ?? null,
            p99: sorted[Math.ceil(sorted.length * 0.99) - 1] ?? null,
            p95: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0,
            recall: this.data.labeled ? this.data.correct / this.data.labeled : null,
        };
    }
}
