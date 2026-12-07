import type { AppState } from '../lib/types'
import {
  CURRENT_VERSION,
  LEGACY_STORAGE_KEYS,
  MIGRATION_KEY,
  STORAGE_KEY,
  validateImportedState,
} from '../lib/storage'
import { IDB_MIGRATION_KEY, LEGACY_STATE_KEY, STATE_KEY } from '../lib/indexedDb'

/** Everything the planner keeps in one browser, copied verbatim.
 *  `local` holds the planner's localStorage entries as the exact strings the
 *  app wrote; `idb` holds every record of the planner's IndexedDB store. */
export type Snapshot = {
  format: 'schedule-planner-move'
  v: 1
  local: Record<string, string>
  idb: Record<string, unknown>
}

/** localStorage keys the move itself writes. They describe the move, not the
 *  planner, so they are never part of a snapshot or its hash. */
export const MOVED_OUT_KEY = 'schedule-planner-moved-out-v1'
export const MOVED_IN_KEY = 'schedule-planner-moved-in-v1'
export const MOVE_NOTICE_KEY = 'schedule-planner-move-notice-v1'
export const MOVE_BOOKKEEPING_KEYS = new Set([MOVED_OUT_KEY, MOVED_IN_KEY, MOVE_NOTICE_KEY])

/** IndexedDB records the receiver writes as a safety net (one full copy of
 *  every snapshot it accepted). Excluded from snapshots for the same reason. */
export const ARCHIVE_PREFIX = 'moved-snapshot-'

/** Only this app's keys travel. The previous address is shared with other
 *  sites under the same host, so nothing else on it is read. */
export function isPlannerKey(key: string): boolean {
  return (key.startsWith('schedule-planner') || key.startsWith('leave-lens')) &&
    !MOVE_BOOKKEEPING_KEYS.has(key)
}

export function isPlannerRecord(key: string): boolean {
  return !key.startsWith(ARCHIVE_PREFIX)
}

/** JSON with object keys sorted at every level, so both origins serialise
 *  the same data to the same bytes and therefore the same hash. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value))
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key]
      if (v !== undefined) out[key] = sortKeys(v)
    }
    return out
  }
  return value
}

/** How many entries a snapshot holds in each store. */
export function countEntries(snapshot: Snapshot): { local: number; idb: number } {
  return { local: Object.keys(snapshot.local).length, idb: Object.keys(snapshot.idb).length }
}

/** True when the snapshot holds any of the app's recovery copies (the
 *  `…-recovery-…` entries it keeps when saved data could not be read, or
 *  when a move kept the other planner). They outlive a reset. */
export function hasRecoveryCopies(snapshot: Snapshot): boolean {
  const isCopy = (key: string) => key.includes('-recovery-')
  return Object.keys(snapshot.local).some(isCopy) || Object.keys(snapshot.idb).some(isCopy)
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function isSnapshot(value: unknown): value is Snapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const s = value as Record<string, unknown>
  if (s.format !== 'schedule-planner-move' || s.v !== 1) return false
  if (!s.local || typeof s.local !== 'object' || Array.isArray(s.local)) return false
  if (!s.idb || typeof s.idb !== 'object' || Array.isArray(s.idb)) return false
  for (const [key, v] of Object.entries(s.local as Record<string, unknown>)) {
    if (!isPlannerKey(key) || typeof v !== 'string') return false
  }
  for (const key of Object.keys(s.idb as Record<string, unknown>)) {
    if (!isPlannerRecord(key)) return false
  }
  return true
}

/** What a snapshot means to the app, decided with the same rules the app's
 *  own loader uses (`loadStateAsync`):
 *  - `state`: a usable planner (the newer of the two v2 copies, or else the
 *    newest legacy copy promoted to the current version);
 *  - `none`: nothing to move (never used, or deliberately reset);
 *  - `unreadable`: saved data exists but the loader would refuse it (damaged,
 *    or written by a newer version). It is still moved, verbatim. */
export type Resolved =
  | { kind: 'state'; state: AppState }
  | { kind: 'none' }
  | { kind: 'unreadable' }

export function resolveSnapshot(snapshot: Snapshot): Resolved {
  const localRaw = snapshot.local[STORAGE_KEY]
  const idbRaw = snapshot.idb[STATE_KEY]
  const local = parseLocal(localRaw)
  const v2 = [local, valid(idbRaw)]
  if (isNewerVersion(local.raw) || isNewerVersion(idbRaw)) return { kind: 'unreadable' }
  const current = newest(v2.map((c) => c.state))
  if (current) return { kind: 'state', state: current }
  if (localRaw !== undefined || idbRaw !== undefined) return { kind: 'unreadable' }

  // A reset (or a completed v2 start) leaves a marker; the loader then never
  // revives legacy copies, so neither do we.
  if (snapshot.local[MIGRATION_KEY] !== undefined || snapshot.idb[IDB_MIGRATION_KEY] === true) {
    return { kind: 'none' }
  }

  const legacyRaw: unknown[] = [
    ...LEGACY_STORAGE_KEYS.map((k) => snapshot.local[k]),
    snapshot.idb[LEGACY_STATE_KEY],
  ]
  const legacy = newest([
    ...LEGACY_STORAGE_KEYS.map((k) => parseLocal(snapshot.local[k]).state),
    valid(snapshot.idb[LEGACY_STATE_KEY]).state,
  ])
  if (legacy) return { kind: 'state', state: { ...legacy, version: CURRENT_VERSION } }
  if (legacyRaw.some((raw) => raw !== undefined && raw !== null)) return { kind: 'unreadable' }
  return { kind: 'none' }
}

function parseLocal(raw: string | undefined): { raw: unknown; state: AppState | null } {
  if (raw === undefined) return { raw: undefined, state: null }
  try {
    const parsed: unknown = JSON.parse(raw)
    return { raw: parsed, state: validateImportedState(parsed) ? parsed : null }
  } catch {
    return { raw, state: null }
  }
}

function valid(raw: unknown): { state: AppState | null } {
  return { state: raw !== undefined && validateImportedState(raw) ? raw : null }
}

function isNewerVersion(raw: unknown): boolean {
  return !!raw && typeof raw === 'object' &&
    typeof (raw as { version?: unknown }).version === 'number' &&
    (raw as { version: number }).version > CURRENT_VERSION
}

function savedAtOf(state: AppState | null | undefined): number {
  return typeof state?.savedAt === 'number' ? state.savedAt : 0
}

function newest(states: (AppState | null)[]): AppState | null {
  let winner: AppState | null = null
  for (const s of states) {
    if (s && (!winner || savedAtOf(s) > savedAtOf(winner))) winner = s
  }
  return winner
}

/** Two planners hold the same data when they differ only in bookkeeping. */
export function sameContent(a: AppState, b: AppState): boolean {
  const strip = (s: AppState) => {
    const rest: Record<string, unknown> = { ...s }
    delete rest.savedAt
    delete rest.version
    return canonicalJson(rest)
  }
  return strip(a) === strip(b)
}

const isDemo = (s: AppState) => s.profile.displayName === 'Demo User'

/** How the receiver combines what arrived with what the permanent address
 *  already holds. The rule: a planner is replaced only by a newer one, and
 *  whichever copy is not kept as the live planner is still stored (`stash`),
 *  so no merge decision ever discards data.
 *
 *  - `use-incoming`: the arriving planner becomes the live planner.
 *  - `keep-destination`: the planner already here stays live.
 *  - `same`: both hold the same data; nothing to change.
 *  - `copy-raw`: the arriving data is unreadable and nothing is here yet; copy
 *    it verbatim so the app's own recovery path treats it exactly as before.
 *  - `nothing`: no planner arrived. */
export type MergeDecision =
  | { action: 'use-incoming'; stash: 'destination' | null }
  | { action: 'keep-destination'; stash: 'incoming' | null }
  | { action: 'same' }
  | { action: 'copy-raw' }
  | { action: 'nothing' }

export function decideMerge(destination: Resolved, incoming: Resolved): MergeDecision {
  if (incoming.kind === 'none') return { action: 'nothing' }
  if (incoming.kind === 'unreadable') {
    return destination.kind === 'none' ? { action: 'copy-raw' } : { action: 'keep-destination', stash: null }
  }
  if (destination.kind === 'none') return { action: 'use-incoming', stash: null }
  // A damaged planner here is left for the app's recovery screen; the arriving
  // one is stored beside it rather than written over it.
  if (destination.kind === 'unreadable') return { action: 'keep-destination', stash: 'incoming' }

  const here = destination.state
  const arriving = incoming.state
  if (sameContent(here, arriving)) return { action: 'same' }
  // The sample planner from the welcome screen is not the user's data.
  if (isDemo(here) && !isDemo(arriving)) return { action: 'use-incoming', stash: 'destination' }
  if (isDemo(arriving) && !isDemo(here)) return { action: 'keep-destination', stash: 'incoming' }
  // Ties keep the planner already here: it is the one the user last saw.
  if (savedAtOf(arriving) > savedAtOf(here)) return { action: 'use-incoming', stash: 'destination' }
  return { action: 'keep-destination', stash: 'incoming' }
}

/** The snapshot's `savedAt` for a planner that replaces `here`. The app's
 *  loader and its cross-tab sync both keep the newer `savedAt`, so a winner
 *  must be strictly newer than what it replaces, or an open tab could write
 *  the older planner straight back. */
export function winnerSavedAt(winner: AppState, here: Resolved): number {
  const replaced = here.kind === 'state' ? savedAtOf(here.state) : 0
  return Math.max(savedAtOf(winner), replaced + 1)
}

/** The same page on the permanent address: the path below the old base is
 *  kept, and so are the query string and fragment. */
export function targetUrl(
  current: { pathname: string; search: string; hash: string },
  sourceBase: string,
  targetOrigin: string,
  targetBase: string,
): string {
  const { pathname, search, hash } = current
  let rest = ''
  if (pathname.startsWith(sourceBase)) rest = pathname.slice(sourceBase.length)
  else if (`${pathname}/` === sourceBase) rest = ''
  // index.html and the 404 fallback are the same app; drop them from the path.
  if (rest === 'index.html' || rest === '404.html') rest = ''
  return `${targetOrigin}${targetBase}${rest}${search}${hash}`
}
