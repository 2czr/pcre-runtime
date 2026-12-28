import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, open, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

const sha = data => createHash('sha256').update(data).digest('hex')
const check = (ok, reason) => { if (!ok) throw Error('PCRE cold storage: ' + reason) }
const id = s => typeof s === 'string' && /^[\p{L}\p{N}_.-]{1,100}$/u.test(s)
const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const max = 64 * 1024 * 1024
const kinds = ['attachment', 'tool-result']
const format = 'pcre-cold-v1'
const algorithm = 'aes-256-gcm'

// Both the absolute directory and its ancestors must be controlled by the
// trusted host. Never accept a filesystem path or key from the model.
async function root(directory) {
  check(typeof directory === 'string' && isAbsolute(directory), 'expected absolute directory')
  const stat = await lstat(directory)
  check(stat.isDirectory() && !stat.isSymbolicLink(), 'expected private directory')
  if (process.platform !== 'win32')
    check(stat.uid === process.getuid() && !(stat.mode & 0o077), 'directory must be owner-only')
  return directory
}

// Publish a complete file without replacing a concurrent archive or backup.
async function put(directory, name, bytes) {
  const temp = join(directory, '.' + randomUUID() + '.part')
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(bytes)
      await file.sync()
    } finally { await file.close() }
    try { await link(temp, join(directory, name)) }
    catch (error) { if (error.code !== 'EEXIST') throw error }
  } finally { await unlink(temp) }
}

async function load(directory, name, length) {
  const path = join(directory, name)
  check((await lstat(path)).isFile(), 'invalid object')
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = await file.stat()
    check(stat.isFile() && stat.size === length, 'invalid object length')
    const bytes = Buffer.alloc(length)
    for (let offset = 0; offset < length;) {
      const { bytesRead } = await file.read(bytes, offset, length-offset, offset)
      check(bytesRead > 0, 'incomplete object')
      offset += bytesRead
    }
    check((await file.stat()).size === length, 'changed object length')
    return bytes
  } finally { await file.close() }
}

export async function coldStorage(client, { directory, project, task, library, key }) {
  check([project, task, library].every(id) && Buffer.isBuffer(key) && key.length === 32, 'invalid binding')
  const secret = Buffer.from(key)
  await root(directory)
  const scope = { project, task, library }
  const metadata = (kind, event, length, hash) => JSON.stringify({ format, kind, event, length, hash })

  function bind({ record, version, source, digest: checksum }) {
    check([record, version, source].every(id) && digest(checksum), 'invalid receipt')
    const handle = Object.freeze({ record, version, source, digest: checksum })
    const aad = Buffer.from(JSON.stringify([format, scope, handle]))
    return { handle, aad, name: sha(aad) + '.blob' }
  }

  async function authorize({ handle }) {
    const { record, version, source, digest } = handle
    const row = await client.call({ op:'read', project, task, record })
    check(row?.r === record && row.v === version && row.l === library && row.s === source &&
      row.origin?.startsWith('pcre-archive/tool/') && row.digest === digest &&
      typeof row.body === 'string' && sha(row.body) === digest, 'stale receipt')
    const info = JSON.parse(row.body)
    const { kind, event, length, hash } = info
    check(kinds.includes(kind) && id(event) && Number.isSafeInteger(length) && length >= 0 &&
      length <= max && /^[a-f0-9]{64}$/.test(hash) && typeof hash === 'string' &&
      row.body === metadata(kind, event, length, hash), 'invalid descriptor')
    return info
  }

  async function decrypt(dir, ref, info) {
    const bytes = await load(dir, ref.name, info.length + 28)
    const decipher = createDecipheriv(algorithm, secret, bytes.subarray(0,12), { authTagLength:16 })
    decipher.setAAD(ref.aad)
    decipher.setAuthTag(bytes.subarray(12,28))
    const plain = decipher.update(bytes.subarray(28))
    try {
      check(decipher.final().length === 0 && sha(plain) === info.hash, 'invalid content')
      return { bytes, plain }
    } catch (error) {
      plain.fill(0)
      throw error
    }
  }

  async function save({ kind, event, bytes }) {
    check(kinds.includes(kind) && id(event) && Buffer.isBuffer(bytes) && bytes.length <= max, 'invalid input')
    const plain = Buffer.from(bytes)
    try {
      const body = metadata(kind, event, plain.length, sha(plain))
      const receipt = await client.call({ op:'archive', ...scope, role:'tool',
        event:sha(JSON.stringify([format,kind,event])), body })
      check(receipt?.verified === true && receipt.digest === sha(body), 'archive mismatch')
      const ref = bind(receipt)
      const info = await authorize(ref)
      const nonce = randomBytes(12)
      const cipher = createCipheriv(algorithm, secret, nonce, { authTagLength:16 })
      cipher.setAAD(ref.aad)
      const ciphertext = cipher.update(plain)
      const tail = cipher.final()
      await put(directory, ref.name, Buffer.concat([nonce, cipher.getAuthTag(), ciphertext, tail]))
      const saved = await decrypt(directory, ref, info)
      saved.plain.fill(0)
      await authorize(ref)
      return ref.handle
    } finally { plain.fill(0) }
  }

  async function read(handle) {
    const ref = bind(handle)
    const { plain } = await decrypt(directory, ref, await authorize(ref))
    try {
      await authorize(ref)
      return plain
    } catch (error) {
      plain.fill(0)
      throw error
    }
  }

  // Backup and recovery use the same operation, with the directories reversed.
  async function copyTo(handle, destination) {
    const ref = bind(handle)
    const info = await authorize(ref)
    const target = await root(destination)
    const source = await decrypt(directory, ref, info)
    source.plain.fill(0)
    await authorize(ref)
    await put(target, ref.name, source.bytes)
    const saved = await decrypt(target, ref, info)
    saved.plain.fill(0)
    await authorize(ref)
    return ref.handle
  }

  return { save, read, copyTo }
}
