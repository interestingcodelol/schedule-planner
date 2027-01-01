import type { AppState } from './types'
import { loadStateFromIdb, loadLegacyStateFromIdb, hasV2MigrationInIdb, preserveStateForRecoveryInIdb, saveStateToIdb, clearIdbState } from './indexedDb'
import { showToast } from './toastBus'

export const STORAGE_KEY = 'schedule-planner-state-v2'
export const LEGACY_STORAGE_KEYS = ['schedule-planner-state-v1', 'leave-lens-state-v1']
export const MIGRATION_KEY = 'schedule-planner-v2-initialized'
const LAST_EXPORT_KEY = 'schedule-planner-last-export'
/** Current schema version. Imported by migrate.ts (the single owner of the
 *  upgrade logic) so the constant lives in one place. */
export const CURRENT_VERSION = 2
const BACKUP_TYPE = 'schedule-planner-backup'
const BEFORE_KEY = 'schedule-planner-before-new-look'

/** The browser may still contain data, so setup must not overwrite it. A retry
 * can recover from transient storage errors without committing a migration. */
export class StorageRecoveryError extends Error {
  constructor(message = 'Saved data could not be safely loaded. Retry before making changes.') {
    super(message)
    this.name = 'StorageRecoveryError'
  }
}

declare const __BUILD_ID__: string

let lastQuotaWarningAt = 0

function warnStorageFailure(reason: 'quota' | 'unavailable'): void {
  const now = Date.now()
  if (now - lastQuotaWarningAt < 30_000) return
  lastQuotaWarningAt = now
  setTimeout(() => {
    showToast({
      message:
        reason === 'quota'
          ? 'Browser storage is full. Recent changes may not be saved. Export a backup or free up space.'
          : 'Browser storage is off, so changes won’t be kept (a private window?).',
      duration: 8000,
    })
  }, 0)
}

/** Synchronous hydration reads only the isolated v2 store. Legacy migration
 * must wait for IndexedDB so the freshest v1 snapshot wins before promotion. */
export function loadState(): AppState | null {
  return parseStoredState(readLocal(STORAGE_KEY))
}

function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    warnStorageFailure('unavailable')
    return null
  }
}

function readLocalForHydration(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    throw new StorageRecoveryError('Browser storage is unavailable. Restore storage access, then retry loading your data.')
  }
}

function parseStoredState(raw: string | null): AppState | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return isPlausibleAppState(parsed) ? parsed : null
  } catch {
    setTimeout(() => showToast({
      message: 'Saved data was corrupted and could not be loaded.',
      duration: 8000,
    }), 0)
    return null
  }
}

function writeLocalSnapshot(state: AppState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
    // Mark only after the snapshot succeeds. A failed migration must not hide
    // the sole remaining legacy copy.
    localStorage.setItem(MIGRATION_KEY, 'true')
  } catch (err) {
    const isQuota = err instanceof DOMException &&
      (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED')
    warnStorageFailure(isQuota ? 'quota' : 'unavailable')
  }
}

function newest(states: (AppState | null)[]): AppState | null {
  return states.reduce<AppState | null>((winner, state) => {
    if (!state) return winner
    const time = typeof state.savedAt === 'number' ? state.savedAt : 0
    const winnerTime = typeof winner?.savedAt === 'number' ? winner.savedAt : 0
    return !winner || time > winnerTime ? state : winner
  }, null)
}

export function saveState(state: AppState): void {
  // The current code owns the v2 ledger semantics, even when setup or import
  // supplied a legacy version number. Never write to either legacy store.
  const current = parseStoredState(readLocal(STORAGE_KEY))
  const savedAt = Math.max(Date.now(), (current?.savedAt ?? 0) + 1)
  const stamped: AppState = { ...state, version: CURRENT_VERSION, savedAt }
  writeLocalSnapshot(stamped)
  saveStateToIdb(stamped).catch(() => {})
}

export function clearState(): void {
  try {
    localStorage.setItem(MIGRATION_KEY, 'true')
    localStorage.removeItem(STORAGE_KEY)
    localStorage.removeItem(BEFORE_KEY)
    for (const key of LEGACY_STORAGE_KEYS) localStorage.removeItem(key)
  } catch {
    warnStorageFailure('unavailable')
  }
  // A persistent IDB marker also prevents resurrection if localStorage is
  // evicted or an old open tab writes another v1 snapshot after this reset.
  clearIdbState().catch(() => {})
}

/** V2 stores arbitrate only with each other. V1 data is considered exactly
 * once, only while neither v2 store nor migration/reset marker exists. A stale
 * pre-ledger tab can keep writing v1 without overwriting or re-importing v2. */
export async function loadStateAsync(signal?: AbortSignal): Promise<AppState | null> {
  try {
    return await loadStateForHydration(signal)
  } catch (error) {
    if (error instanceof StorageRecoveryError) throw error
    throw new StorageRecoveryError('The browser database could not be read. Close other Schedule Planner tabs, then retry loading your data.')
  }
}

// While a recovery copy is being written another tab may save to IndexedDB
// alone (for example when localStorage is full). Read it again before the
// synchronous local check, so changes in either store restart arbitration.
async function preserveDamagedRecord(record: unknown): Promise<boolean> {
  try {
    await preserveStateForRecoveryInIdb(record)
    const latest = await loadStateFromIdb()
    if (latest === null || hasUnsupportedVersion(latest) || isPlausibleAppState(latest)) return false
    return JSON.stringify(latest) === JSON.stringify(record)
  } catch {
    throw new StorageRecoveryError('An unreadable saved copy could not be preserved or verified. Free browser storage, then retry; your original data is unchanged.')
  }
}

// A retry can finish before the previous browser request answers. Recheck
// cancellation after each asynchronous boundary before repairing either store.
async function loadStateForHydration(signal?: AbortSignal): Promise<AppState | null> {
  const idbRaw = await loadStateFromIdb()
  signal?.throwIfAborted()
  const localRaw = readLocalForHydration(STORAGE_KEY)
  // A newer app's schema is not a damaged copy to repair from an older one.
  // Preserve both stores until compatible code can interpret that snapshot.
  if (hasUnsupportedVersion(idbRaw) || hasUnsupportedStoredVersion(localRaw)) {
    throw new StorageRecoveryError('Saved data was created by a newer Schedule Planner version. Update the app before loading it.')
  }
  const localState = parseStoredState(localRaw)
  const idbState = idbRaw && isPlausibleAppState(idbRaw) ? idbRaw : null
  const current = newest([localState, idbState])
  if (current) {
    if (localRaw !== null && !localState) preserveLocalForRecovery(localRaw)
    if (idbRaw !== null && !idbState) {
      const unchanged = await preserveDamagedRecord(idbRaw)
      signal?.throwIfAborted()
      if (!unchanged || readLocalForHydration(STORAGE_KEY) !== localRaw) return loadStateAsync(signal)
    }
    if (current !== localState) writeLocalSnapshot(current)
    const selectedLocalRaw = readLocalForHydration(STORAGE_KEY)
    if (!idbState || current !== idbState &&
      (current.savedAt ?? 0) > (idbState.savedAt ?? 0)) {
      await saveStateToIdb(current, signal)
      signal?.throwIfAborted()
      if (readLocalForHydration(STORAGE_KEY) !== selectedLocalRaw) return loadStateAsync(signal)
    }
    return current
  }
  // Even an unreadable/unsupported v2 record must not silently restore v1.
  if (localRaw !== null || idbRaw !== null) {
    throw new StorageRecoveryError('Saved data could not be read safely. Your stored copies have been kept for recovery.')
  }
  if (readLocalForHydration(MIGRATION_KEY) !== null || await hasV2MigrationInIdb()) return null
  signal?.throwIfAborted()

  const legacyIdbRaw = await loadLegacyStateFromIdb()
  signal?.throwIfAborted()
  const legacyLocalRaw = LEGACY_STORAGE_KEYS.map(readLocalForHydration)
  const legacyIdb = legacyIdbRaw && isPlausibleAppState(legacyIdbRaw) ? legacyIdbRaw : null
  const legacy = newest([
    ...legacyLocalRaw.map(parseStoredState),
    legacyIdb,
  ])
  if (!legacy) {
    if (legacyIdbRaw !== null || legacyLocalRaw.some((raw) => raw !== null)) {
      throw new StorageRecoveryError('Existing saved data could not be read safely. Your original data has been kept for recovery.')
    }
    return null
  }

  // Another tab may have initialized v2 while the legacy IDB read was pending.
  const migratedWhileReading = await hasV2MigrationInIdb()
  signal?.throwIfAborted()
  if (migratedWhileReading || readLocalForHydration(STORAGE_KEY) !== null ||
      readLocalForHydration(MIGRATION_KEY) !== null ||
      LEGACY_STORAGE_KEYS.some((key, index) => readLocalForHydration(key) !== legacyLocalRaw[index])) return loadStateAsync(signal)
  const promoted = { ...legacy, version: CURRENT_VERSION }
  writeLocalSnapshot(promoted)
  const promotedLocalRaw = readLocalForHydration(STORAGE_KEY)
  await saveStateToIdb(promoted, signal)
  signal?.throwIfAborted()
  if (readLocalForHydration(STORAGE_KEY) !== promotedLocalRaw) return loadStateAsync(signal)
  return promoted
}

/** A local snapshot the planner can open from before IndexedDB is read. */
export interface InstantSnapshot {
  state: AppState
  /** The exact bytes it was parsed from, to tell later whether they changed. */
  raw: string
}

/** Opening a saved planner must not wait for IndexedDB. Every save writes the
 * localStorage copy first, synchronously, so it is normally the newest copy.
 * Return it only when it is readable, plausible and of a supported version.
 * Anything else (empty, corrupt, newer schema, storage blocked, a pre-v2
 * planner still to migrate) returns null so loadStateAsync decides with both
 * stores, as before. Pure: no toast, no write. */
export function loadInstantSnapshot(): InstantSnapshot | null {
  let raw: string | null
  try {
    raw = localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (hasUnsupportedVersion(parsed) || !isPlausibleAppState(parsed)) return null
  return { state: parsed, raw }
}

/** What the background check of IndexedDB found after an instant open.
 *  - keep: the opened copy (or a newer local one another tab wrote since) is
 *    the newest; nothing to swap.
 *  - newer: IndexedDB holds a strictly newer valid copy than localStorage.
 *  - recheck: localStorage was emptied or damaged meanwhile (for example a
 *    reset in another tab); decide again with the full blocking load. */
export type InstantReconcile =
  | { kind: 'keep' }
  | { kind: 'newer'; state: AppState }
  | { kind: 'local-changed'; state: AppState }
  | { kind: 'recheck' }

/** The arbitration loadStateAsync does, run after the planner is already on
 * screen. It never writes the active records: the caller holds every save
 * until this settles, so neither store can be overwritten before both were
 * read. It keeps the existing safety branches: a newer-schema copy in either
 * store refuses, an unreadable IndexedDB record is preserved for recovery
 * before anything can replace it, and a failed read is an error, not "empty". */
export async function reconcileInstantSnapshot(openedRaw: string): Promise<InstantReconcile> {
  let idbRaw: AppState | null
  try {
    idbRaw = await loadStateFromIdb()
  } catch {
    throw new StorageRecoveryError('The browser database could not be read. Close other Schedule Planner tabs, then retry loading your data.')
  }
  const localRaw = readLocalForHydration(STORAGE_KEY)
  if (hasUnsupportedVersion(idbRaw) || hasUnsupportedStoredVersion(localRaw)) {
    throw new StorageRecoveryError('Saved data was created by a newer Schedule Planner version. Update the app before loading it.')
  }
  // Read the current local copy, not the one we opened: another tab may have
  // saved (or reset) while IndexedDB was being read.
  let localState: AppState | null = null
  if (localRaw) {
    try {
      const parsed: unknown = JSON.parse(localRaw)
      if (isPlausibleAppState(parsed)) localState = parsed
    } catch {
      /* handled as recheck below */
    }
  }
  if (!localState) return { kind: 'recheck' }
  const idbState = idbRaw && isPlausibleAppState(idbRaw) ? idbRaw : null
  if (idbRaw !== null && !idbState) {
    // The next save replaces this record; keep its exact contents first.
    const unchanged = await preserveDamagedRecord(idbRaw)
    if (!unchanged || readLocalForHydration(STORAGE_KEY) !== localRaw) return { kind: 'recheck' }
  }
  if (idbState && (idbState.savedAt ?? 0) > (localState.savedAt ?? 0)) {
    return { kind: 'newer', state: idbState }
  }
  // Another tab saved while IndexedDB was being read. Its storage event may
  // not have arrived yet, so hand that copy over rather than let the first
  // save here replace it unseen.
  if (localRaw !== openedRaw) return { kind: 'local-changed', state: localState }
  return { kind: 'keep' }
}

/** Keep a valid copy the planner is not going to use (a newer IndexedDB copy
 * found after the user had already changed something) before the next save
 * replaces it. Rejects if it could not be kept, so the caller stops saving. */
export async function keepCopyForRecovery(state: AppState): Promise<void> {
  try {
    await preserveStateForRecoveryInIdb(state)
  } catch {
    throw new StorageRecoveryError('A newer saved copy could not be kept. Free browser storage, then retry; your saved data is unchanged.')
  }
}

/** Keep an in-memory planner that could not be saved normally (the
 * background check failed after the user changed something) beside the
 * untouched saved copies. The localStorage copy is written synchronously
 * (before the first await), so it also works from a pagehide handler. A full
 * localStorage, the usual reason the stores diverge, falls back to an
 * IndexedDB recovery record. Resolves false only if neither store took it. */
export async function keepUnsavedForRecovery(state: AppState): Promise<boolean> {
  const snapshot = { ...state, version: CURRENT_VERSION }
  try {
    preserveLocalForRecovery(JSON.stringify(snapshot))
    return true
  } catch {
    try {
      await preserveStateForRecoveryInIdb(snapshot)
      return true
    } catch {
      return false
    }
  }
}

function hasUnsupportedVersion(value: unknown): boolean {
  return !!value && typeof value === 'object' &&
    typeof (value as { version?: unknown }).version === 'number' &&
    (value as { version: number }).version > CURRENT_VERSION
}

function hasUnsupportedStoredVersion(raw: string | null): boolean {
  if (!raw) return false
  try {
    return hasUnsupportedVersion(JSON.parse(raw))
  } catch {
    return false
  }
}

function preserveLocalForRecovery(raw: string): void {
  try {
    const suffix = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Math.random().toString(36).slice(2)
    localStorage.setItem(`${STORAGE_KEY}-recovery-${Date.now()}-${suffix}`, raw)
  } catch {
    throw new StorageRecoveryError('An unreadable saved copy could not be preserved. Free browser storage, then retry; your original data is unchanged.')
  }
}

/** Validate before arbitration as well as hydration. A shallow shape check can
 * promote a newer broken record over the only usable copy in the other store.
 * The import validator allows fields introduced by additive migrations to be
 * missing, while checking every present record consumed by the app. */
function isPlausibleAppState(value: unknown): value is AppState {
  return validateImportedState(value)
}

const TAB_ID =
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2)

/** Subscribe to cross-tab state changes. Fires when another tab writes to the
 *  same storage key — caller refreshes its in-memory state to avoid the "two
 *  tabs blow away each other's saves" race. */
export function subscribeToCrossTabUpdates(
  onUpdate: (state: AppState) => void,
): () => void {
  const handler = (e: StorageEvent) => {
    if (e.key !== STORAGE_KEY || !e.newValue) return
    try {
      const parsed = JSON.parse(e.newValue)
      if (!isPlausibleAppState(parsed)) return
      // Storage events are queued; a newer local write (or reset) may already
      // exist by delivery time. Never let that stale event rewind this tab.
      const localRaw = readLocal(STORAGE_KEY)
      const localState = parseStoredState(localRaw)
      if (localState && (parsed.savedAt ?? 0) <= (localState.savedAt ?? 0) &&
          JSON.stringify(parsed) !== JSON.stringify(localState)) return
      if (localRaw === null && readLocal(MIGRATION_KEY) !== null) return
      onUpdate(parsed)
    } catch {
      /* ignore — corrupted incoming write */
    }
  }
  window.addEventListener('storage', handler)
  return () => window.removeEventListener('storage', handler)
}

export function getTabId(): string {
  return TAB_ID
}

/** Build the canonical export filename for "now", dated in the user's local
 * calendar (an evening export west of UTC must not be stamped tomorrow). */
export function backupFilename(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const local = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return `schedule-planner-backup-${local}.json`
}

/** Wrap v2 data so pre-ledger importers reject it rather than double-debiting
 * active trips. The new importer continues to accept legacy root snapshots. */
export function buildBackupJson(state: AppState): string {
  const appVersion =
    typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'unknown'
  const envelope = {
    _backupType: BACKUP_TYPE,
    _schemaVersion: CURRENT_VERSION,
    state: { ...state, version: CURRENT_VERSION },
    _exportedAt: new Date().toISOString(),
    _appVersion: appVersion,
    _note: 'Restore this backup in Schedule Planner v2 or later. Older builds cannot interpret daily booked balances safely.',
  }
  return JSON.stringify(envelope, null, 2)
}

/** Record that a backup was just produced (download/clipboard/share). Read by
 *  BackupNag as a fallback so the staleness chip clears even when the export
 *  came from a path that doesn't touch the profile. */
export function markExported(date = new Date()): void {
  try {
    localStorage.setItem(LAST_EXPORT_KEY, date.toISOString())
  } catch {
    // Non-fatal — the profile.lastExportDate is the primary signal.
  }
}

/** ISO timestamp of the most recent export, or null if none recorded. */
export function getLastExportTimestamp(): string | null {
  try {
    return localStorage.getItem(LAST_EXPORT_KEY)
  } catch {
    return null
  }
}

/** Set the saved plan aside once, byte for byte, before the new look can change
 *  anything in it. It stays out of the way of every normal save. */
export function keepPlanBeforeNewLook(): void {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw && localStorage.getItem(BEFORE_KEY) === null) localStorage.setItem(BEFORE_KEY, raw)
  } catch { /* storage is full or off: the plan itself is untouched */ }
}

/** The plan as it was before the new look, for a file. Null when there is none. */
export function planBeforeNewLook(): AppState | null {
  const raw = readLocal(BEFORE_KEY)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return isPlausibleAppState(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function savePlanBeforeNewLook(state: AppState): void {
  download(state, 'schedule-planner-before-new-look.json')
}

export function exportState(state: AppState): void {
  download(state, backupFilename())
  markExported()
}

function download(state: AppState, filename: string): void {
  const blob = new Blob([buildBackupJson(state)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

/** Result of attempting to parse a pasted/uploaded backup. */
export type ParsedBackup =
  | { ok: true; state: AppState }
  | { ok: false; error: string }

/** Robust import entry point used by both the file picker and the paste box.
 *
 *  Accepts: the new envelope (with `_`-prefixed metadata), legacy raw AppState
 *  JSON, or anything in between. Strips metadata fields, validates via
 *  `validateImportedState`, and returns a human-readable error on failure so
 *  the UI can surface it directly. */
export function parseImportedBackup(raw: string): ParsedBackup {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: false, error: 'Nothing to restore yet. Paste or choose a backup file first.' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return {
      ok: false,
      error: "That isn't valid JSON. Make sure you copied the whole backup file, including the opening { and closing }.",
    }
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      error: "This doesn't look like a Schedule Planner backup.",
    }
  }

  const envelope = parsed as Record<string, unknown>
  let payload = envelope
  if ('state' in envelope) {
    if (envelope._backupType !== BACKUP_TYPE || envelope._schemaVersion !== CURRENT_VERSION ||
        !envelope.state || typeof envelope.state !== 'object' || Array.isArray(envelope.state)) {
      return { ok: false, error: 'This backup uses an unsupported or invalid format. Update Schedule Planner before importing it.' }
    }
    payload = envelope.state as Record<string, unknown>
    if (payload.version !== CURRENT_VERSION) {
      return { ok: false, error: 'The backup schema version does not match its contents.' }
    }
  }
  // Legacy root envelopes carry `_` metadata beside the AppState fields.
  const stripped: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(payload)) {
    if (!key.startsWith('_')) stripped[key] = value
  }

  if (!validateImportedState(stripped)) {
    // Point at the most likely missing/invalid piece so the message is useful.
    const obj = stripped as Record<string, unknown>
    let detail = 'the data is missing required fields or is from an incompatible app'
    if (!obj.profile || typeof obj.profile !== 'object') {
      detail = 'missing the profile section'
    } else if (!Array.isArray(obj.plannedVacations)) {
      detail = 'missing the planned vacations list'
    } else if (!obj.policy || typeof obj.policy !== 'object') {
      detail = 'missing the leave policy'
    } else if (typeof obj.version !== 'number') {
      detail = 'missing a version number'
    }
    return {
      ok: false,
      error: `This doesn't look like a Schedule Planner backup: ${detail}.`,
    }
  }

  return { ok: true, state: stripped }
}

/** One-line confirmation shown after a successful restore. Shared by the
 *  welcome screen and Settings → Data so both report the same thing. */
export function describeRestoredBackup(state: AppState): string {
  const vacationCount = state.plannedVacations.length
  const syncIso = state.profile.lastSyncDate ?? state.profile.lastPaydayDate
  let asOf = ''
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(syncIso) ? new Date(`${syncIso}T00:00:00`) : null
  if (parsed && !isNaN(parsed.getTime())) {
    asOf = `, with your hours of ${parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
  }
  return `Restored ${vacationCount} planned trip${vacationCount === 1 ? '' : 's'}${asOf}`
}

export function validateImportedState(data: unknown): data is AppState {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return false
  const obj = data as Record<string, unknown>

  if (typeof obj.version !== 'number' || !Number.isInteger(obj.version) || obj.version < 1 || obj.version > CURRENT_VERSION) return false
  // theme, when present, must be exactly 'light' or 'dark'. Older exports may
  // omit it (migration doesn't backfill theme, so require it here as before),
  // but a garbage value must be rejected rather than imported and crashing.
  if (obj.theme !== 'light' && obj.theme !== 'dark') return false
  if (obj.showTour !== undefined && typeof obj.showTour !== 'boolean') return false
  if (obj.savedAt !== undefined && !isNonnegativeFinite(obj.savedAt)) return false
  if (!Array.isArray(obj.plannedVacations)) return false

  // Each planned vacation must be a well-formed object so the rest of the app
  // (projection, catch-up, calendar) doesn't crash on a malformed entry.
  for (const v of obj.plannedVacations) {
    if (typeof v !== 'object' || v === null) return false
    const pv = v as Record<string, unknown>
    if (typeof pv.id !== 'string') return false
    for (const key of ['note', 'customEmoji', 'timeOffStart', 'timeOffEnd']) {
      if (pv[key] !== undefined && typeof pv[key] !== 'string') return false
    }
    if (pv.locked !== undefined && typeof pv.locked !== 'boolean') return false
    if (typeof pv.startDate !== 'string' || !isValidIsoDate(pv.startDate)) return false
    if (typeof pv.endDate !== 'string' || !isValidIsoDate(pv.endDate)) return false
    if (pv.endDate < pv.startDate) return false
    for (const key of ['hoursPerDay', 'actualHoursUsed']) {
      if (pv[key] !== undefined && !isNonnegativeFinite(pv[key])) return false
    }
    if (pv.kind !== undefined && pv.kind !== 'planned' && pv.kind !== 'logged_past') return false
    if (pv.debitedFrom !== undefined && !isPoolBreakdown(pv.debitedFrom)) return false
    if (pv.appliedDeductions !== undefined) {
      if (!Array.isArray(pv.appliedDeductions)) return false
      const dates = new Set<string>()
      for (const row of pv.appliedDeductions) {
        if (!row || typeof row !== 'object') return false
        const d = row as Record<string, unknown>
        if (typeof d.date !== 'string' || !isValidIsoDate(d.date) || d.date < pv.startDate || d.date > pv.endDate || dates.has(d.date)) return false
        if (!isNonnegativeFinite(d.hours) || !isPoolBreakdown(d.drawn)) return false
        const drawn = d.drawn as { vacation: number; sick: number; bank: number }
        if (drawn.vacation + drawn.sick + drawn.bank > (d.hours as number) + 0.02) return false
        dates.add(d.date)
      }
    }
    if (
      pv.hourSource !== undefined &&
      !['vacation', 'sick', 'bank', 'any'].includes(pv.hourSource as string)
    ) {
      return false
    }
  }

  // bankHoursLog is optional in older exports, but if present must be an array.
  if (obj.bankHoursLog !== undefined && !Array.isArray(obj.bankHoursLog)) return false
  for (const entry of (obj.bankHoursLog ?? []) as unknown[]) {
    if (!entry || typeof entry !== 'object') return false
    const bank = entry as Record<string, unknown>
    if (typeof bank.id !== 'string' || typeof bank.date !== 'string' || !isValidIsoDate(bank.date)) return false
    if (typeof bank.hours !== 'number' || !Number.isFinite(bank.hours)) return false
    if (bank.note !== undefined && typeof bank.note !== 'string') return false
    if (bank.appliedToBalance !== undefined && typeof bank.appliedToBalance !== 'boolean') return false
  }

  // History is optional in older snapshots, but malformed rows would crash
  // reconciliation or the history UI after the snapshot had been promoted.
  if (obj.catchUpHistory !== undefined && !Array.isArray(obj.catchUpHistory)) return false
  for (const entry of (obj.catchUpHistory ?? []) as unknown[]) {
    if (!entry || typeof entry !== 'object') return false
    const history = entry as Record<string, unknown>
    if (typeof history.ranOn !== 'string' || !isValidIsoDate(history.ranOn) ||
        typeof history.syncedTo !== 'string' || !isValidIsoDate(history.syncedTo) ||
        typeof history.summary !== 'string' || !Array.isArray(history.events)) return false
    for (const event of history.events) {
      if (!event || typeof event !== 'object') return false
      const row = event as Record<string, unknown>
      if (typeof row.date !== 'string' || !isValidIsoDate(row.date) ||
          typeof row.type !== 'string' || typeof row.label !== 'string' ||
          !['vacation', 'sick', 'bank'].includes(row.pool as string) ||
          typeof row.delta !== 'number' || !Number.isFinite(row.delta)) return false
    }
  }

  const profile = obj.profile as Record<string, unknown> | undefined
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return false
  if (typeof profile.displayName !== 'string') return false
  if (profile.timezone !== undefined && typeof profile.timezone !== 'string') return false
  if (profile.lastExportDate !== undefined && typeof profile.lastExportDate !== 'string') return false
  if (profile.backupRemindersDisabled !== undefined && typeof profile.backupRemindersDisabled !== 'boolean') return false
  if (profile.backupReminderDays !== undefined && !isNonnegativeFinite(profile.backupReminderDays)) return false
  if (typeof profile.hireDate !== 'string' || !isValidIsoDate(profile.hireDate)) return false
  if (typeof profile.currentVacationHours !== 'number' || !isFinite(profile.currentVacationHours)) return false
  if (typeof profile.currentSickHours !== 'number' || !isFinite(profile.currentSickHours)) return false
  if (typeof profile.lastPaydayDate !== 'string' || !isValidIsoDate(profile.lastPaydayDate)) return false
  // lastSyncDate is optional in older exports; migration backfills it.
  if (
    profile.lastSyncDate !== undefined &&
    (typeof profile.lastSyncDate !== 'string' || !isValidIsoDate(profile.lastSyncDate))
  ) {
    return false
  }
  // payoutsSettledThrough is newer still; absent means "same as lastSyncDate".
  if (
    profile.payoutsSettledThrough !== undefined &&
    (typeof profile.payoutsSettledThrough !== 'string' ||
      !isValidIsoDate(profile.payoutsSettledThrough) ||
      (typeof profile.lastSyncDate === 'string' && profile.payoutsSettledThrough > profile.lastSyncDate))
  ) {
    return false
  }
  // currentBankHours is optional in older exports; migration backfills to 0.
  if (
    profile.currentBankHours !== undefined &&
    (typeof profile.currentBankHours !== 'number' || !isFinite(profile.currentBankHours))
  ) {
    return false
  }

  const policy = obj.policy as Record<string, unknown> | undefined
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return false
  if (policy.hideBankHours !== undefined && typeof policy.hideBankHours !== 'boolean') return false
  if (!Array.isArray(policy.accrualTiers) || policy.accrualTiers.length === 0) return false
  // Each accrual tier must have finite minYears/hoursPerPayPeriod and a
  // number|null maxYears, or computeAccrualTier produces NaN balances.
  for (const t of policy.accrualTiers) {
    if (typeof t !== 'object' || t === null) return false
    const tier = t as Record<string, unknown>
    if (tier.label !== undefined && typeof tier.label !== 'string') return false
    if (typeof tier.minYears !== 'number' || !isFinite(tier.minYears)) return false
    if (typeof tier.hoursPerPayPeriod !== 'number' || !isFinite(tier.hoursPerPayPeriod)) return false
    if (
      tier.maxYears !== null &&
      (typeof tier.maxYears !== 'number' || !isFinite(tier.maxYears))
    ) {
      return false
    }
  }
  if (!Array.isArray(policy.workDaysPerWeek) || policy.workDaysPerWeek.length === 0) return false
  // Work days are day-of-week indices 0–6.
  for (const d of policy.workDaysPerWeek) {
    if (typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 6) return false
  }
  if (typeof policy.payPeriodLengthDays !== 'number' || !Number.isInteger(policy.payPeriodLengthDays) || policy.payPeriodLengthDays <= 0) return false
  if (typeof policy.hoursPerWorkDay !== 'number' || !Number.isFinite(policy.hoursPerWorkDay) || policy.hoursPerWorkDay <= 0 || policy.hoursPerWorkDay > 24) return false

  for (const key of ['sickLeaveAnnualGrant', 'sickLeaveMaxBalance', 'sickLeaveCarryoverCap', 'carryoverFixedCap']) {
    if (policy[key] !== undefined && !isNonnegativeFinite(policy[key])) return false
  }
  if (!['annual_accrual', 'fixed_hours', 'unlimited'].includes(policy.carryoverCapStrategy as string)) return false
  if (!Array.isArray(policy.holidays)) return false
  for (const rule of policy.holidays) {
    if (!rule || typeof rule !== 'object') return false
    const h = rule as Record<string, unknown>
    if (typeof h.name !== 'string' || !Number.isInteger(h.month) || (h.month as number) < 1 || (h.month as number) > 12) return false
    if (h.weekendObservance !== 'none' && h.weekendObservance !== 'nearest_weekday') return false
    if (h.startYear !== undefined && (!Number.isInteger(h.startYear) || (h.startYear as number) < 1)) return false
    if (h.type === 'fixed') {
      if (!isValidMonthDay(h, false)) return false
    } else if (h.type === 'nth_weekday' || h.type === 'last_weekday') {
      if (!Number.isInteger(h.weekday) || (h.weekday as number) < 0 || (h.weekday as number) > 6) return false
      if (h.type === 'nth_weekday' && (!Number.isInteger(h.n) || (h.n as number) < 1 || (h.n as number) > 5)) return false
    } else return false
  }


  // Month/day anchor objects, when present, must be well-formed {month, day}
  // so projection/catch-up don't crash reading .month/.day.
  if (!isValidMonthDay(policy.carryoverPayoutDate, true)) return false
  if (!isValidMonthDay(policy.bankHoursPayoutStart, true)) return false
  if (!isValidMonthDay(policy.bankHoursPayoutEnd, true)) return false
  if (policy.bankHoursPayoutTiming !== undefined && policy.bankHoursPayoutTiming !== 'payday' && policy.bankHoursPayoutTiming !== 'exact_date') return false

  return true
}

/** Validate an optional `{ month, day }` anchor. When `optional` is true,
 *  `undefined` passes (migration backfills it); any present value must be an
 *  object with numeric month/day. */
function isValidMonthDay(value: unknown, optional: boolean): boolean {
  if (value === undefined) return optional
  if (typeof value !== 'object' || value === null) return false
  const md = value as Record<string, unknown>
  return (
    typeof md.month === 'number' &&
    Number.isInteger(md.month) && md.month >= 1 && md.month <= 12 &&
    typeof md.day === 'number' &&
    Number.isInteger(md.day) && md.day >= 1 && md.day <= 31
  )
}

function isValidIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const date = new Date(`${s}T00:00:00Z`)
  return !isNaN(date.getTime()) && date.toISOString().slice(0, 10) === s
}

function isNonnegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isPoolBreakdown(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const pools = value as Record<string, unknown>
  return ['vacation', 'sick', 'bank'].every((key) => isNonnegativeFinite(pools[key]))
}
