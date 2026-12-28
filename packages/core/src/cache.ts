import { AsyncLocalStorage } from 'node:async_hooks'

// Each slot holds at most one projection. It may only be used after
// PostgreSQL has checked the current RLS-visible row versions.
class FrameSlot {
  frame?: { key: string; stamp: string; until: number; items: any[][]; scores: Map<string,number[]> }
  private timer?: NodeJS.Timeout
  remember(frame: FrameSlot['frame']) {
    clearTimeout(this.timer)
    this.frame = frame
    if (frame)
      this.timer = setTimeout(() => {
        this.frame = undefined
      }, 30000).unref()
  }
}

// One Core per PostgreSQL login. Keep ordinary retrieval from evicting the
// narrower delivery projection on every alternating search/context pair.
// Never allocate a slot per task or retain previous delivery scopes.
type Ranking = {
  key: string
  stamp: string
  until: number
  candidates: number
  matches: [string, { score: number; c: string; channels: string[] }][]
}

export class DerivedCache {
  // Large frames exceed the 1024-piece cap. Retain one bounded ranking
  // without original text. Always fetch fresh originals under current RLS.
  private ranking?: Ranking
  private expires?: NodeJS.Timeout
  lookupRanking(key: string) {
    const entry = this.ranking
    return entry && entry.key === key && entry.until > Date.now() ? entry : undefined
  }
  rememberRanking(entry: Omit<Ranking, 'until'>) {
    clearTimeout(this.expires)
    this.ranking = undefined
    if (entry.matches.length > 256 || !entry.stamp) return
    this.ranking = { ...entry, matches: structuredClone(entry.matches), until: Date.now() + 30000 }
    this.expires = setTimeout(() => { this.ranking = undefined }, 30000).unref()
  }
  // Four most recent field plans per login, never a list per task. Store
  // locators only. A fresh visible database stamp is required on each use.
  private readonly fields = new Map<string, Ranking>()
  private fieldExpiry?: NodeJS.Timeout
  private scheduleFieldExpiry() {
    clearTimeout(this.fieldExpiry)
    const now = Date.now()
    for (const [key, value] of this.fields) if (value.until <= now) this.fields.delete(key)
    if (!this.fields.size) return
    const next = Math.min(...Array.from(this.fields.values(), v => v.until))
    this.fieldExpiry = setTimeout(() => this.scheduleFieldExpiry(), next - now).unref()
  }
  lookupFields(key: string) {
    const plan = this.fields.get(key)
    if (plan && plan.until > Date.now()) return plan
    this.fields.delete(key)
    return undefined
  }
  rememberFields(entry: Omit<Ranking, 'until'>) {
    this.fields.delete(entry.key)
    if (!entry.stamp || !entry.matches.length || entry.matches.length > 42) return
    if (this.fields.size >= 4) this.fields.delete(this.fields.keys().next().value!)
    this.fields.set(entry.key, { ...entry, matches: structuredClone(entry.matches), until: Date.now() + 30000 })
    this.scheduleFieldExpiry()
  }
  readonly ordinary = new FrameSlot()
  readonly delivery = new FrameSlot()
  sizes = new Map<string, number>()
  vectors = new Map<string, number[]>()
}
export const activeCache = new AsyncLocalStorage<DerivedCache>()
