/** Everything that turns a plan into something the server can't read, and a
 *  code into something that works once. Only the browser's own crypto. */

const te = new TextEncoder()
const td = new TextDecoder()
type Bytes = Uint8Array<ArrayBuffer>

export const randomBytes = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(n))

export function toText(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.subarray(i, i + 4096))
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function fromText(text: string): Bytes {
  return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
}

async function stretch(secret: Bytes, info: string, bits: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits'])
  const out = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: te.encode('schedule-planner'), info: te.encode(info) }, key, bits)
  return new Uint8Array(out)
}

const aes = (raw: Bytes) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])

/** The key the plan is locked with, from the link's own secret. */
export const planKey = async (root: Bytes): Promise<CryptoKey> => aes(await stretch(root, 'plan', 256))

export async function digest(bytes: Bytes): Promise<string> {
  const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(sum.subarray(0, 16), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** A real plan is far below this; something small that unpacks to more is not one. */
const UNPACKED = 4 * 1024 * 1024

async function pipe(bytes: Bytes, through: GenericTransformStream): Promise<Bytes> {
  const reader = new Blob([bytes]).stream().pipeThrough(through as ReadableWritablePair<Uint8Array, Uint8Array>).getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    size += part.value.length
    if (size > UNPACKED) {
      void reader.cancel()
      throw new Error('too-big')
    }
    parts.push(part.value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

const FORMAT = 1
const IV = 12
/** Sizes are rounded up to this, so the length says little about the plan. */
const BLOCK = 2048

/** `bound` ties a sealed plan to its place: an old copy handed out as a newer
 *  one, or one plan's copy as another's, does not open. */
export async function seal(key: CryptoKey, bound: string, value: unknown, block = BLOCK): Promise<Bytes> {
  let body: Bytes = te.encode(JSON.stringify(value))
  const packed = typeof CompressionStream === 'function'
  if (packed) body = await pipe(body, new CompressionStream('gzip'))
  const plain = new Uint8Array(Math.ceil((5 + body.length) / block) * block)
  plain[0] = packed ? 1 : 0
  new DataView(plain.buffer).setUint32(1, body.length)
  plain.set(body, 5)
  const iv = randomBytes(IV)
  const locked = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(bound) }, key, plain)
  const out = new Uint8Array(1 + IV + locked.byteLength)
  out[0] = FORMAT
  out.set(iv, 1)
  out.set(new Uint8Array(locked), 1 + IV)
  return out
}

/** Not opened by our key: cut off, changed on the way, or not ours. */
export class Damaged extends Error {}

export async function unseal(key: CryptoKey, bound: string, sealed: Bytes): Promise<unknown> {
  const locked = { name: 'AES-GCM', iv: sealed.subarray(1, 1 + IV), additionalData: te.encode(bound) }
  const opened = await crypto.subtle.decrypt(locked, key, sealed.subarray(1 + IV)).catch(() => { throw new Damaged() })
  if (sealed[0] !== FORMAT) throw new Error('newer')
  const plain = new Uint8Array(opened)
  const size = new DataView(plain.buffer).getUint32(1)
  let body: Bytes = plain.slice(5, 5 + size)
  if (plain[0] === 1) body = await pipe(body, new DecompressionStream('gzip'))
  return JSON.parse(td.decode(body))
}

/** No I, L, O or U: nothing that reads as something else. 10 characters are
 *  50 bits, for the ten minutes a code lives. */
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const CODE_LENGTH = 10
const ROUNDS = 300_000

export const newCode = () => Array.from(randomBytes(CODE_LENGTH), (b) => LETTERS[b & 31]).join('')
export const showCode = (code: string) => `${code.slice(0, 5)} ${code.slice(5)}`
/** The scanned picture carries this instead: full strength, nothing to guess. */
export const newScanKey = () => toText(randomBytes(16))

export type Slip = { kind: 'typed' | 'scanned'; secret: string }

/** Read what a person typed or pasted: the code with any spaces, dashes or
 *  mixed-up letters, or the whole link from the picture. */
export function readCode(input: string): Slip | null {
  const text = input.trim()
  const link = /(?:^|[#&])link=([\w-]{22})(?:$|&)/.exec(text) ?? /^([\w-]{22})$/.exec(text)
  if (link) return { kind: 'scanned', secret: link[1] }
  const code = text.toUpperCase().replace(/[\s\-–.]/g, '').replaceAll('O', '0').replace(/[IL]/g, '1')
  return code.length === CODE_LENGTH && [...code].every((c) => LETTERS.includes(c)) ? { kind: 'typed', secret: code } : null
}

/** Where on the server the slip waits, and the key it is locked with. The
 *  server gets the place only. */
export async function slipKeys(slip: Slip): Promise<{ place: string; key: CryptoKey }> {
  let raw: Bytes
  if (slip.kind === 'scanned') raw = await stretch(fromText(slip.secret), 'scan', 384)
  else {
    const key = await crypto.subtle.importKey('raw', te.encode(slip.secret), 'PBKDF2', false, ['deriveBits'])
    raw = new Uint8Array(await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: te.encode('schedule-planner typed code'), iterations: ROUNDS }, key, 384))
  }
  return { place: toText(raw.slice(0, 16)), key: await aes(raw.slice(16)) }
}
