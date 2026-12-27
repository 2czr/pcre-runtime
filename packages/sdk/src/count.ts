import { createHash } from 'node:crypto'
import type { Client } from './index.js'

const digest = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex')
const isHash = (value: unknown) =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const safeName = (key: unknown): key is string =>
  typeof key === 'string' &&
  /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key) &&
  key !== 'constructor' &&
  key !== 'prototype'

/** Format LF-separated fields for a trusted host. Never infer the selector from a draft. */
export function orderCount(text: string, field: string): string {
  if (typeof text !== 'string' || !safeName(field))
    throw Error('Invalid count input')
  const seen = new Set<string>()
  const other: string[] = []
  let selected: string | undefined
  for (const line of text.split('\n')) {
    const sep = line.indexOf('=')
    const key = line.slice(0, sep)
    if (
      sep < 1 ||
      !safeName(key) ||
      seen.has(key) ||
      /[\r\u2028\u2029]/u.test(line)
    )
      throw Error('Invalid or duplicate tool field')
    seen.add(key)
    if (key === field) {
      const value = line.slice(sep + 1)
      if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value)))
        throw Error('Invalid count value')
      selected = line
    } else other.push(line)
  }
  if (!selected) throw Error('Missing count field')
  return [...other, selected].join('\n')
}

export interface CountConfig {
  project: string
  task: string
  library: string
  ruleHash: string
  field: string
  allow: readonly string[]
  /** Host must authorize this source. Return UTF-8 bytes produced by JSON.stringify. */
  read: (source: string) => Buffer | Promise<Buffer>
}
export interface CountRequest {
  event: string
  source: string
  expectedDigest: string
  parent?: string
}
export interface CountResult {
  text: string
  draftStatus: 'omitted' | 'matched' | 'corrected'
  evidence: {
    project: string
    task: string
    ruleHash: string
    field: string
    source: string
    sha256: string
    record: string
    version: string
  }
}

const nonempty = (s: unknown) => typeof s === 'string' && s.trim().length > 0

/** For a single approved counter. The optional model draft is used only for comparison. */
export function verifiedCount(
  client: Pick<Client, 'call'>,
  config: CountConfig,
) {
  const { field, project, task, library, ruleHash, read } = config
  if (
    !safeName(field) ||
    !Array.isArray(config.allow) ||
    !config.allow.includes(field)
  )
    throw Error('Count field not approved')
  if (
    ![project, task, library].every(nonempty) ||
    !isHash(ruleHash) ||
    typeof read !== 'function'
  )
    throw Error('Missing trusted configuration')

  const authorize = async (query: string) => {
    const view = await client.call({
      op: 'context',
      project,
      task,
      query,
      current: query,
      window: 4096,
      delivery: { history: 'none' },
    })
    const text = view?.delivery?.stable?.system
    if (
      !nonempty(text) ||
      digest(text) !== ruleHash ||
      view.historyDecision?.searches !== 0
    )
      throw Error('Unapproved policy')
  }
  return async function deliver(
    { event, source, expectedDigest, parent }: CountRequest,
    modelText?: string,
  ): Promise<CountResult> {
    if (modelText !== undefined && typeof modelText !== 'string')
      throw Error('Invalid draft')
    if (
      !nonempty(source) ||
      source.length > 512 ||
      !nonempty(event) ||
      !isHash(expectedDigest) ||
      (parent !== undefined && !nonempty(parent))
    )
      throw Error('Bad source or event')
    const query =
      'Read approved fields ' + field + ' from source ' + expectedDigest
    await authorize(query)
    const bytes = await read(source)
    if (!Buffer.isBuffer(bytes) || digest(bytes) !== expectedDigest)
      throw Error('Changed input')
    const raw = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes)
    const data = JSON.parse(raw)
    // Reject ambiguous input (duplicate keys, rounding, negative zero) before writing.
    if (
      !data ||
      Object.getPrototypeOf(data) !== Object.prototype ||
      JSON.stringify(data) !== raw ||
      !Object.hasOwn(data, field) ||
      !Number.isSafeInteger(data[field]) ||
      data[field] < 0
    )
      throw Error('Missing or invalid count')
    const value: number = data[field]
    const results = [{ key: field, state: 'present', value }]
    const body = JSON.stringify({ source, sha256: expectedDigest, results })
    const receipt = await client.call({
      op: 'archive',
      project,
      task,
      library,
      role: 'tool',
      event,
      body,
      ...(parent ? { parent } : {}),
    })
    if (
      receipt?.verified !== true ||
      receipt.digest !== digest(body) ||
      !nonempty(receipt.record) ||
      !nonempty(receipt.version)
    )
      throw Error('Invalid archive receipt')
    const saved = await client.call({
      op: 'read',
      record: receipt.record,
      task,
      project,
    })
    if (
      saved?.l !== library ||
      saved.r !== receipt.record ||
      saved.v !== receipt.version ||
      saved.body !== body ||
      saved.digest !== receipt.digest
    )
      throw Error('Archive mismatch')
    await authorize(query)
    const text = String(value)
    return {
      text,
      draftStatus:
        modelText === undefined
          ? 'omitted'
          : modelText.trim() === text
            ? 'matched'
            : 'corrected',
      evidence: {
        project,
        task,
        ruleHash,
        field,
        source,
        sha256: expectedDigest,
        record: receipt.record,
        version: receipt.version,
      },
    }
  }
}
