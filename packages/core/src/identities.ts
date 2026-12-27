import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
export const kinds = [
  'harness',
  'partition',
  'library',
  'knowledge',
  'record',
  'chunk',
  'version',
  'source',
] as const
export type Kind = (typeof kinds)[number]
export const id = (kind: Kind) => kind + '_' + randomUUID()
export const parseId = (kind: Kind, s: string) => {
  const raw = s.startsWith(kind + '_') ? s.slice(kind.length + 1) : kind === 'record' ? s : ''
  return kind + '_' + z.uuid().parse(raw).toLowerCase()
}
export const verbs = [
  'read',
  'write',
  'retrieve',
  'inject',
  'compress',
  'cross_reference',
  'delete',
  'restore',
  'manage_partition',
  'manage_policy',
] as const
export type Principal = { login: string; password: string; harness: string; agent: string }
export const scope = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[\p{L}\p{N}_.-]+$/u)
export const partitions = z
  .array(
    z.strictObject({ name: scope, priority: z.int().min(0).max(100), compressible: z.boolean() }),
  )
  .min(1)
  .parse(JSON.parse(readFileSync(new URL('./partitions.json', import.meta.url), 'utf8')))
