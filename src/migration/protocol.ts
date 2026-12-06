/** Messages between the bridge (previous address, the opener) and the
 *  receiver (permanent address, the window it opened). Every message names
 *  the move's one-time nonce; each side also checks the exact sender origin
 *  and the exact sender window before reading anything else. */

export type ReadyMessage = { type: 'sp-move:ready'; nonce: string }
export type OfferMessage = {
  type: 'sp-move:offer'
  nonce: string
  /** The snapshot as canonical JSON. Its SHA-256 is `hash`. */
  payload: string
  hash: string
  counts: { local: number; idb: number }
}
export type Outcome = 'moved' | 'kept-newer-here' | 'already-here' | 'same' | 'copied-for-recovery' | 'nothing-to-move'
export type AckMessage = {
  type: 'sp-move:ack'
  nonce: string
  hash: string
  counts: { local: number; idb: number }
  outcome: Outcome
  verified: true
}
export type ErrorMessage = { type: 'sp-move:error'; nonce: string; message: string }
export type DoneMessage = { type: 'sp-move:done'; nonce: string }

/** Generous ceiling: browsers cap localStorage near 5 MB per origin. */
export const MAX_PAYLOAD_CHARS = 32 * 1024 * 1024

const NONCE_RE = /^[0-9a-f]{32}$/
const HASH_RE = /^[0-9a-f]{64}$/

export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function isNonce(value: unknown): value is string {
  return typeof value === 'string' && NONCE_RE.test(value)
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function isCounts(value: unknown): value is { local: number; idb: number } {
  const c = record(value)
  return !!c && Number.isInteger(c.local) && Number.isInteger(c.idb) &&
    (c.local as number) >= 0 && (c.idb as number) >= 0
}

export function isReady(value: unknown, nonce: string): value is ReadyMessage {
  const m = record(value)
  return !!m && m.type === 'sp-move:ready' && m.nonce === nonce
}

export function isOffer(value: unknown, nonce: string): value is OfferMessage {
  const m = record(value)
  return !!m && m.type === 'sp-move:offer' && m.nonce === nonce &&
    typeof m.payload === 'string' && m.payload.length <= MAX_PAYLOAD_CHARS &&
    typeof m.hash === 'string' && HASH_RE.test(m.hash) && isCounts(m.counts)
}

export function isAck(value: unknown, nonce: string): value is AckMessage {
  const m = record(value)
  return !!m && m.type === 'sp-move:ack' && m.nonce === nonce &&
    typeof m.hash === 'string' && HASH_RE.test(m.hash) && isCounts(m.counts) &&
    typeof m.outcome === 'string' && m.verified === true
}

export function isError(value: unknown, nonce: string): value is ErrorMessage {
  const m = record(value)
  return !!m && m.type === 'sp-move:error' && m.nonce === nonce && typeof m.message === 'string'
}

export function isDone(value: unknown, nonce: string): value is DoneMessage {
  const m = record(value)
  return !!m && m.type === 'sp-move:done' && m.nonce === nonce
}
