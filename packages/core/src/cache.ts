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
  readonly ordinary = new FrameSlot()
  readonly delivery = new FrameSlot()
  sizes = new Map<string, number>()
  vectors = new Map<string, number[]>()
}
export const activeCache = new AsyncLocalStorage<DerivedCache>()
