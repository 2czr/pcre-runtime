import {assembled,layout} from './chunk-integrity.js'
import {randomUUID} from 'node:crypto'
import type {PoolClient} from 'pg'
import {activeCache,type DerivedCache} from './cache.js'

// The ticket names a disposable per-Core copy, not an authorization. It
// becomes usable only after the exact history_state tuple is visible to RLS.
type Snapshot={
  scope:string; stamp:string; seal:string; token:string; generation:number
  items:any[]; inputs:any[]; originals:Map<string,any>; state:any; rows:any[]; serialized:string
  expires:number; timer?:NodeJS.Timeout
}
const snapshots=new WeakMap<DerivedCache,Snapshot>()
export function discardSnapshot(){
  const cache=activeCache.getStore()
  if(cache){clearTimeout(snapshots.get(cache)?.timer);snapshots.delete(cache)}
}
export function snapshot(scope:string){
  const cache=activeCache.getStore()
  const s=cache&&snapshots.get(cache)
  return s?.scope===scope&&s.expires>Date.now()?s:undefined
}
export function remember(s:Omit<Snapshot,'expires'|'token'>){
  const cache=activeCache.getStore()
  if(!cache||!s.stamp||s.items.reduce((n,m)=>n+m.body.length,0)>524288)return
  discardSnapshot()
  // Zod owns the parsed inputs. The only exported rows are detached in
  // dispatch. Do not copy all originals and scores on each generation.
  const copy:Snapshot={...s,expires:Date.now()+60000,token:randomUUID()}
  snapshots.set(cache,copy)
  copy.timer=setTimeout(()=>{if(snapshots.get(cache)===copy)snapshots.delete(cache)},60000).unref()
  return copy.token
}

// Build and verify the seal in a SINGLE statement snapshot. An UPDATE,
// rebuild, deletion, addition, swap or table rewrite changes tuple identity.
// Include server/database identity and the transaction epoch. The cache is
// local and short-lived. RLS and time-dependent successor checks run even
// when no bytes have changed. No trust in a caller-provided version vector.
export async function validateSet(c:PoolClient,l:string,records:any[],base?:Snapshot){
  const split=base?.items.length??0
  // With no suffix, the previous and current proofs are identical. Read
  // every visible tuple version in order, without rebuilding the chunk
  // window or computing a second copy of the same digest. Keep the exact
  // cold stamp format, including the epoch and the full chunk sequence.
  if(base&&split===records.length){
    const {rows:[proof]}=await c.query(`
      WITH identities AS (
        SELECT z.ord,o.r,o.tableoid::text||':'||o.xmin::text||':'||o.ctid::text AS ver
        FROM unnest($2::text[]) WITH ORDINALITY z(r,ord)
        JOIN original o ON o.r=z.r AND o.l=$1
        WHERE o.r IN (SELECT * FROM current_history_set($1,$2::text[]))
      ), stamps AS (
        SELECT o.ord,json_build_array(o.r,o.ver,
          string_agg(c.tableoid::text||':'||c.xmin::text||':'||c.ctid::text,',' ORDER BY c.position))::text AS stamp
        FROM identities o JOIN chunk c ON c.r=o.r AND c.l=$1
        GROUP BY o.ord,o.r,o.ver
      )
      SELECT count(*)::int AS n,
        encode(sha256(convert_to(current_database()||':'||extract(epoch from pg_postmaster_start_time())::text||':'||
          (txid_current()>>32)::text||':'||string_agg(stamp,'|' ORDER BY ord),'UTF8')),'hex') AS seal
      FROM stamps`,[l,records.map(o=>o.r)])
    if(proof?.n!==split||proof.seal!==base.seal)return
    return base.seal
  }
  const {rows}=await c.query(`
    WITH visible AS MATERIALIZED (
      SELECT o.r,o.s,o.v,o.origin,o.event,o.created,o.digest,CASE WHEN z.ord>$3::bigint THEN o.body END AS body,
        o.tableoid::text||':'||o.xmin::text||':'||o.ctid::text AS ver, z.ord
      FROM unnest($2::text[]) WITH ORDINALITY z(r,ord)
      JOIN original o ON o.r=z.r AND o.l=$1
      WHERE o.r IN (SELECT * FROM current_history_set($1,$2::text[]))
    ), pieces AS (
      SELECT o.ord,o.r,o.ver,c.c,c.position,
        c.tableoid::text||':'||c.xmin::text||':'||c.ctid::text AS version,
        CASE WHEN o.ord>$3 THEN c.part END AS part,
        row_number() OVER w AS seq,
        lead(CASE WHEN o.ord>$3 THEN left(c.part,16) END) OVER w AS following
      FROM visible o LEFT JOIN chunk c ON c.r=o.r AND c.l=$1
      WINDOW w AS (PARTITION BY o.ord ORDER BY c.position)
    ), checked AS (
      SELECT ch.ord,ch.r,ch.ver,count(ch.c) AS n,
        string_agg(ch.version,',' ORDER BY ch.position) AS versions,
        bool_and(${layout}) FILTER (WHERE ch.ord>$3) AS intact,
        ${assembled} FILTER (WHERE ch.ord>$3) AS rebuilt
      FROM pieces ch GROUP BY ch.ord,ch.r,ch.ver
    ), stamps AS (
      SELECT q.ord,json_build_array(q.r,q.ver,q.versions)::text AS stamp,
        CASE WHEN q.ord<=$3 THEN true ELSE
          q.intact IS TRUE AND q.n>0 AND q.rebuilt COLLATE "C"=o.body
          AND o.digest=encode(sha256(convert_to(o.body,'UTF8')),'hex')
          AND o.digest=($4::text[])[(q.ord-$3)::int] AND o.v=($5::text[])[(q.ord-$3)::int]
          AND o.s=($6::text[])[(q.ord-$3)::int] AND o.origin=($7::text[])[(q.ord-$3)::int]
          AND o.event=($8::text[])[(q.ord-$3)::int] AND o.created=($9::timestamptz[])[(q.ord-$3)::int]
        END AS ok
      FROM checked q JOIN visible o ON o.r=q.r
    ), epoch AS (
      SELECT current_database()||':'||extract(epoch from pg_postmaster_start_time())::text||':'||
        (txid_current()>>32)::text||':' AS id
    )
    SELECT count(*)::int AS n,bool_and(ok IS TRUE) AS intact,
      encode(sha256(convert_to((SELECT id FROM epoch)||string_agg(stamp,'|' ORDER BY ord),'UTF8')),'hex') AS seal,
      encode(sha256(convert_to((SELECT id FROM epoch)||(string_agg(stamp,'|' ORDER BY ord) FILTER (WHERE ord<=$3)),'UTF8')),'hex') AS previous
    FROM stamps`,[l,records.map(o=>o.r),split,...['digest','v','s','origin','event','createdStamp'].map(k=>records.slice(split).map(o=>o[k]))])
  const r=rows[0]
  if(!r||r.n!==records.length||r.intact!==true||!r.seal||base&&r.previous!==base.seal)return
  return r.seal as string
}
