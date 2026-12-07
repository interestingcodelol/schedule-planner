import type { AppState } from '../lib/types'
import { CURRENT_VERSION, LEGACY_STORAGE_KEYS, MIGRATION_KEY, STORAGE_KEY } from '../lib/storage'
import { IDB_MIGRATION_KEY, LEGACY_STATE_KEY, STATE_KEY } from '../lib/indexedDb'
import {
  ARCHIVE_PREFIX,
  MOVE_NOTICE_KEY,
  MOVED_IN_KEY,
  canonicalJson,
  countEntries,
  decideMerge,
  isSnapshot,
  resolveSnapshot,
  sameContent,
  sha256Hex,
  winnerSavedAt,
  type Snapshot,
} from './merge'
import type { Outcome } from './protocol'
import { putIdbRecords, readIdbRecord, readSnapshot } from './snapshotIo'

/** Keys whose meaning is "the live planner". They are written only through
 *  the merge decision, never copied blindly over what is already here. */
const LIVE_LOCAL_KEYS = new Set([STORAGE_KEY, MIGRATION_KEY, ...LEGACY_STORAGE_KEYS])
const LIVE_IDB_KEYS = new Set([STATE_KEY, LEGACY_STATE_KEY, IDB_MIGRATION_KEY])

export type MoveNotice = { kind: 'replaced' | 'kept'; copyKey: string; at: string }

export class MoveRejected extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MoveRejected'
  }
}

function readMovedIn(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(MOVED_IN_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((h): h is string => typeof h === 'string') : []
  } catch {
    return []
  }
}

function copyKey(): string {
  const suffix = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Math.random().toString(36).slice(2)
  // Same naming as the app's own recovery copies: kept, never loaded.
  return `${STORAGE_KEY}-recovery-${Date.now()}-moved-${suffix}`
}

export type Accepted = { outcome: Outcome; counts: { local: number; idb: number } }

/** Read the verbatim safety copy back and count its entries, so the receipt
 *  reports what this address actually holds, not what the sender claimed. */
async function confirmArchive(archiveKey: string, payload: string): Promise<{ local: number; idb: number }> {
  const stored = await readIdbRecord(archiveKey)
  if (stored !== payload) throw new MoveRejected('The safety copy could not be confirmed.')
  const parsed: unknown = JSON.parse(stored)
  if (!isSnapshot(parsed)) throw new MoveRejected('The safety copy could not be confirmed.')
  return countEntries(parsed)
}

/** Accept one snapshot from the previous address. Returns only after every
 *  write is committed and read back. Throws (writing nothing that replaces
 *  existing data) when the payload is malformed or a write fails.
 *
 *  Write order matters near the ~5 MB localStorage quota: the safety copy
 *  first, then the live planner (and the copy of any planner it replaces),
 *  and only then supporting entries. A supporting localStorage entry that
 *  does not fit is skipped rather than failing the move; it stays in the
 *  verbatim safety copy, so nothing is lost and a retry can't fail the same
 *  way forever. */
export async function acceptSnapshot(payload: string, claimedHash: string): Promise<Accepted> {
  const hash = await sha256Hex(payload)
  if (hash !== claimedHash) throw new MoveRejected('The planner data arrived incomplete. Try again.')
  let incoming: Snapshot
  try {
    const parsed: unknown = JSON.parse(payload)
    if (!isSnapshot(parsed) || canonicalJson(parsed) !== payload) throw new Error('shape')
    incoming = parsed
  } catch {
    throw new MoveRejected('The planner data was not in the expected format.')
  }

  const archiveKey = `${ARCHIVE_PREFIX}${hash}`
  // The same snapshot again (a retry, a second tab, a later visit): no-op.
  if (readMovedIn().includes(hash) && (await readIdbRecord(archiveKey)) === payload) {
    return { outcome: 'already-here', counts: await confirmArchive(archiveKey, payload) }
  }

  // Safety net first: one verbatim copy of what arrived, before anything else
  // here changes. Every later step can then fail without losing the data.
  await putIdbRecords({ [archiveKey]: payload }, true)

  const destination = await readSnapshot()
  const here = resolveSnapshot(destination)
  const arriving = resolveSnapshot(incoming)
  const decision = decideMerge(here, arriving)
  const copyAll = decision.action === 'copy-raw'
  // Legacy originals are inert once a v2 planner and its marker exist here
  // (the loader never revives them), so they travel too and nothing is lost.
  const legacyInert = decision.action === 'use-incoming' ||
    destination.local[MIGRATION_KEY] !== undefined || destination.idb[IDB_MIGRATION_KEY] === true
  const legacyLocal = new Set(LEGACY_STORAGE_KEYS)

  // Supporting entries (recovery copies, reminders) that are not here yet.
  const localToCopy: Record<string, string> = {}
  for (const [key, value] of Object.entries(incoming.local)) {
    if (key in destination.local) continue
    if (!copyAll && LIVE_LOCAL_KEYS.has(key) && !(legacyInert && legacyLocal.has(key))) continue
    localToCopy[key] = value
  }
  const idbToCopy: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(incoming.idb)) {
    if (key in destination.idb) continue
    if (!copyAll && LIVE_IDB_KEYS.has(key) && !(legacyInert && key === LEGACY_STATE_KEY)) continue
    idbToCopy[key] = value
  }
  // The live planner first, so it lands even when supporting entries would
  // not all fit.
  let winner: AppState | null = null
  let notice: MoveNotice | null = null
  if (decision.action === 'use-incoming' && arriving.kind === 'state') {
    if (decision.stash === 'destination' && here.kind === 'state') {
      // Keep the planner being replaced before replacing it.
      const key = copyKey()
      localStorage.setItem(key, JSON.stringify(here.state))
      notice = { kind: 'replaced', copyKey: key, at: new Date().toISOString() }
    }
    winner = { ...arriving.state, version: CURRENT_VERSION, savedAt: winnerSavedAt(arriving.state, here) }
    const text = JSON.stringify(winner)
    localStorage.setItem(STORAGE_KEY, text)
    localStorage.setItem(MIGRATION_KEY, 'true')
    await putIdbRecords({ [STATE_KEY]: winner, [IDB_MIGRATION_KEY]: true }, false)
  } else if (decision.action === 'keep-destination' && decision.stash === 'incoming' && arriving.kind === 'state') {
    const key = copyKey()
    localStorage.setItem(key, JSON.stringify(arriving.state))
    notice = { kind: 'kept', copyKey: key, at: new Date().toISOString() }
  }
  if (notice) localStorage.setItem(MOVE_NOTICE_KEY, JSON.stringify(notice))

  // Unreadable data copied verbatim IS the planner here, so those keys must
  // land; everything else in localStorage is supporting and best-effort.
  const required = (key: string) => copyAll && LIVE_LOCAL_KEYS.has(key)
  for (const [key, value] of Object.entries(localToCopy)) {
    if (required(key)) localStorage.setItem(key, value)
  }
  await putIdbRecords(idbToCopy, true)
  const written: Record<string, string> = {}
  for (const [key, value] of Object.entries(localToCopy)) {
    if (required(key)) {
      written[key] = value
      continue
    }
    try {
      localStorage.setItem(key, value)
      written[key] = value
    } catch {
      // Over quota: skipped. It is still in the verbatim safety copy.
    }
  }

  // Read everything back before confirming.
  const after = await readSnapshot()
  const counts = await confirmArchive(archiveKey, payload)
  if (winner) {
    const live = resolveSnapshot(after)
    if (live.kind !== 'state' || !sameContent(live.state, winner)) {
      throw new MoveRejected('Your planner could not be confirmed at the new address.')
    }
  }
  for (const [key, value] of Object.entries(written)) {
    if (after.local[key] !== value) throw new MoveRejected('Some planner data could not be confirmed.')
  }
  for (const key of Object.keys(idbToCopy)) {
    if (!(key in after.idb)) throw new MoveRejected('Some planner data could not be confirmed.')
  }

  try {
    const movedIn = readMovedIn().filter((h) => h !== hash)
    movedIn.push(hash)
    localStorage.setItem(MOVED_IN_KEY, JSON.stringify(movedIn.slice(-50)))
  } catch {
    // Over quota: not fatal. The same snapshot arriving again re-runs the
    // merge, which finds the same data and changes nothing.
  }

  return { outcome: outcomeOf(decision.action), counts }
}

function outcomeOf(action: ReturnType<typeof decideMerge>['action']): Outcome {
  switch (action) {
    case 'use-incoming': return 'moved'
    case 'keep-destination': return 'kept-newer-here'
    case 'same': return 'same'
    case 'copy-raw': return 'copied-for-recovery'
    case 'nothing': return 'nothing-to-move'
  }
}
