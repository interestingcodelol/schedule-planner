import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import type { AppState, BankHoursEntry, PlannedVacation } from './lib/types'
import {
  loadStateAsync,
  loadInstantSnapshot,
  reconcileInstantSnapshot,
  keepCopyForRecovery,
  keepUnsavedForRecovery,
  saveState,
  clearState,
  subscribeToCrossTabUpdates,
  describeRestoredBackup,
  buildBackupJson,
  backupFilename,
  validateImportedState,
} from './lib/storage'
import { SetupWizard } from './components/SetupWizard'
import { Dashboard } from './components/Dashboard'
import { markNewLookKnown } from './lib/look'
import { UpdateBanner } from './components/UpdateBanner'
import { AppContext } from './context'
import { dateRange } from './lib/answer'
import { catchUpState, summarizeCatchUp } from './lib/catchUp'
import { showToast } from './lib/toastBus'
import { getNowInZone } from './lib/timeUtils'
import { migrateState } from './lib/migrate'
import { applyDebit, applyRefund, applyBreakdownRefund } from './lib/balances'
import { unbookPlannedEntry, unbookPlannedDates, editPlanned } from './lib/plannedLedger'
import { planAddition } from './lib/plannedMerge'
import { bankPayoutDates, countWorkDays, payoutsSettledThrough } from './lib/projection'
import { addDays, format, parseISO } from 'date-fns'
import { showMoveNoticeOnce } from './migration/moveNotice'
import { noteBalanceEdit } from './linking/ledger'
import { LazyPanelBoundary } from './components/LazyPanelBoundary'
import { LINKING, LinkingContext, useLinking } from './linking/useLinking'

// Only for the moment a device is linked.
const JoinScreen = lazy(() => import('./linking/JoinScreen').then((m) => ({ default: m.JoinScreen })))

const CATCH_UP_HISTORY_LIMIT = 50
const r2 = (n: number) => Math.round(n * 100) / 100

function appendCatchUpHistory(state: AppState, result: ReturnType<typeof catchUpState>): AppState {
  if (!result.applied) return result.state
  const tz = state.profile.timezone || 'America/New_York'
  const entry = {
    ranOn: getNowInZone(tz).isoDate,
    syncedTo: result.syncedTo,
    summary: summarizeCatchUp(result.events),
    events: result.events.map((e) => ({
      date: e.date,
      type: e.type,
      pool: e.pool,
      delta: e.delta,
      label: e.label,
    })),
  }
  const prev = result.state.catchUpHistory ?? []
  const next = [entry, ...prev].slice(0, CATCH_UP_HISTORY_LIMIT)
  return { ...result.state, catchUpHistory: next }
}

/**
 * Run the catch-up reconciliation and toast a one-line summary if anything
 * changed. Used by both the synchronous localStorage hydration path and the
 * async IndexedDB hydration path so they apply the same fast-forward logic.
 */
function reconcile(state: AppState): AppState {
  const result = catchUpState(state)
  if (result.applied) {
    // Defer the toast so subscribers (which mount with the Dashboard) are
    // listening when it fires.
    setTimeout(() => {
      showToast({
        message: summarizeCatchUp(result.events),
        duration: 6000,
      })
    }, 0)
  }
  return appendCatchUpHistory(state, result)
}

/** Has a bank payout already settled into the stored balance paid out hours
 *  banked on `entryDate`? A payout zeroes everything banked through its own
 *  date, so an entry on the payout day counts as paid out. */
function bankEntryPaidOut(state: AppState, entryDate: string): boolean {
  const settled =
    payoutsSettledThrough(state.profile) ?? getNowInZone(state.profile.timezone || 'America/New_York').isoDate
  return bankPayoutDates(
    state.policy,
    parseISO(state.profile.lastPaydayDate),
    Number(entryDate.slice(0, 4)) - 1,
    Number(settled.slice(0, 4)) + 1,
  ).some((d) => {
    const iso = format(d, 'yyyy-MM-dd')
    return iso >= entryDate && iso <= settled
  })
}

/** Field-level identity check: did any of the user-visible balance fields
 *  change? Used to know when to bump lastSyncDate on a manual edit. */
function balancesChanged(
  prev: AppState['profile'],
  next: AppState['profile'],
): boolean {
  return (
    prev.currentVacationHours !== next.currentVacationHours ||
    prev.currentSickHours !== next.currentSickHours ||
    prev.currentBankHours !== next.currentBankHours ||
    prev.lastPaydayDate !== next.lastPaydayDate ||
    prev.hireDate !== next.hireDate
  )
}

/** Migration plus catch-up without side effects, so it can run during the
 *  first render. The caller shows the summary toast, if any, from an effect. */
function restoreSnapshot(state: AppState): { state: AppState; catchUpMessage: string | null } {
  const migrated = migrateState(state)
  const result = catchUpState(migrated)
  return {
    state: appendCatchUpHistory(migrated, result),
    catchUpMessage: result.applied ? summarizeCatchUp(result.events) : null,
  }
}

interface InstantOpen {
  restored: AppState
  /** The exact local bytes it was opened from. */
  raw: string
  isDemo: boolean
  catchUpMessage: string | null
}

/** Open straight from the synchronous localStorage copy when it is usable.
 *  Returns null (the blocking two-store load) for anything else. */
function openInstantly(): InstantOpen | null {
  const snapshot = loadInstantSnapshot()
  if (!snapshot) return null
  try {
    const { state, catchUpMessage } = restoreSnapshot(snapshot.state)
    return { restored: state, raw: snapshot.raw, isDemo: snapshot.state.profile.displayName === 'Demo User', catchUpMessage }
  } catch {
    // Let the blocking load meet the same problem and show its error card.
    return null
  }
}

/** A hung browser database must not hold saves forever while the planner is
 *  usable: past this, the check fails safely (error card, edits kept). */
const STORAGE_CHECK_TIMEOUT_MS = 6000

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error('The browser database did not answer. Close other Schedule Planner tabs, then retry; your saved data is unchanged.'))
    }, STORAGE_CHECK_TIMEOUT_MS)
    promise.then(
      (value) => { window.clearTimeout(timer); resolve(value) },
      (error: unknown) => { window.clearTimeout(timer); reject(error) },
    )
  })
}

function downloadPlanner(state: AppState, suffix: string): void {
  const url = URL.createObjectURL(new Blob([buildBackupJson(state)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = backupFilename().replace('.json', `-${suffix}.json`)
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Hydration phases:
 *  - loading: the blocking two-store load (no usable local copy); card shown.
 *  - syncing: opened from the local copy; IndexedDB is read in the background
 *    and no save of any kind happens until that check settles.
 *  - settling: another copy turned up (newer in IndexedDB, or saved by
 *    another tab) after the user changed something; it is being kept for
 *    recovery before saves resume.
 *  - ready: both stores checked; saves flow normally.
 *  - error: a store could not be checked safely; card with Try again. */
type Hydration = 'loading' | 'syncing' | 'settling' | 'ready' | 'error'

/** Apply a settings edit only if the result is something the loader accepts.
 *  An edit the loader would reject (a cleared date field, hours per day over
 *  24) would otherwise be saved and leave the app stuck on the recovery screen
 *  after a reload. A rejected edit leaves the field showing the old value. */
function keepIfLoadable<T extends { state: AppState | null }>(prev: T, next: AppState): T {
  if (prev.state && validateImportedState(prev.state) && !validateImportedState(next)) return prev
  return { ...prev, state: next }
}

export default function App() {
  const [instant] = useState(openInstantly)
  const [{ state, isDemo }, setAppData] = useState<{ state: AppState | null; isDemo: boolean }>(() =>
    instant ? { state: instant.restored, isDemo: instant.isDemo } : { state: null, isDemo: false },
  )
  const [hydration, setHydration] = useState<Hydration>(instant ? 'syncing' : 'loading')
  const [hydrationAttempt, setHydrationAttempt] = useState(0)
  const [hydrationError, setHydrationError] = useState('')
  // Keep a downloadable copy until recovery is confirmed, even across retries.
  const [unsavedDownload, setUnsavedDownload] = useState<AppState | null>(null)
  const lastPersistedRef = useRef<AppState | null>(null)
  // The state the planner opened with (or last took from another tab). While
  // saves are held, anything else on screen is a change the user made.
  const baselineRef = useRef<AppState | null>(instant?.restored ?? null)
  // Another copy to keep before saves resume (settling).
  const keepCopyRef = useRef<AppState | null>(null)
  // Catch-up summary for a swap to another copy, shown once it is applied.
  const swapToastRef = useRef<string | null>(null)
  // Changes made while saves were held that could not be saved normally.
  const unsavedRef = useRef<AppState | null>(null)
  const holdingRef = useRef(instant !== null)
  // Bumped by a reset during the check, so its late result is ignored.
  const checkGenerationRef = useRef(0)
  const stateRef = useRef<AppState | null>(state)

  // Never let changes made during the background check vanish: if that check
  // fails or must start over, keep them as a recovery copy beside the
  // untouched saved copies.
  useEffect(() => {
    holdingRef.current = hydration === 'syncing' || hydration === 'settling'
    stateRef.current = state
    const unsaved = unsavedRef.current
    if (!unsaved) return
    unsavedRef.current = null
    setUnsavedDownload(unsaved)
    void withTimeout(keepUnsavedForRecovery(unsaved)).catch(() => false).then((kept) => {
      if (kept) {
        setUnsavedDownload((copy) => copy === unsaved ? null : copy)
        return
      }
      showToast({
        message: 'We couldn’t confirm that your changes were saved. Download them before closing this page.',
        duration: 60_000,
        action: { label: 'Download changes', onClick: () => downloadPlanner(unsaved, 'unsaved-changes') },
      })
    })
  }, [hydration, state])

  // Closing or hiding the page while saves are held must not lose changes.
  useEffect(() => {
    let lastKept: AppState | null = null
    const keepIfHeld = () => {
      const current = stateRef.current
      if (!holdingRef.current || !current || current === baselineRef.current || current === lastKept) return
      lastKept = current
      void keepUnsavedForRecovery(current)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') keepIfHeld()
    }
    window.addEventListener('pagehide', keepIfHeld)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', keepIfHeld)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  useEffect(() => {
    const message = instant?.catchUpMessage
    if (!message) return
    const t = window.setTimeout(() => showToast({ message, duration: 6000 }), 0)
    return () => window.clearTimeout(t)
  }, [instant])

  // Background check of IndexedDB after an instant open. Saves are held until
  // it settles, so neither store is written before both have been read.
  useEffect(() => {
    if (!instant) return
    let active = true
    const stashEdits = (prev: { state: AppState | null; isDemo: boolean }) => {
      if (prev.state && prev.state !== baselineRef.current) unsavedRef.current = prev.state
    }
    const generation = checkGenerationRef.current
    const current = () => active && generation === checkGenerationRef.current
    withTimeout(reconcileInstantSnapshot(instant.raw)).then((outcome) => {
      if (!current()) return
      if (outcome.kind === 'keep') {
        setHydration('ready')
        return
      }
      if (outcome.kind === 'recheck') {
        // Local storage was emptied or damaged meanwhile (e.g. a reset in
        // another tab). Decide again with the full blocking load.
        setAppData((prev) => {
          stashEdits(prev)
          return { state: null, isDemo: false }
        })
        setHydration('loading')
        setHydrationAttempt((n) => n + 1)
        return
      }
      // 'newer' (IndexedDB) or 'local-changed' (another tab saved).
      const other = outcome.state
      const restored = restoreSnapshot(other)
      // Captured outside the updater so a repeated call decides the same way.
      const base = baselineRef.current
      setAppData((prev) => {
        // Decided inside the updater so an edit still being rendered counts.
        if (prev.state !== base) {
          keepCopyRef.current = other
          swapToastRef.current = null
          return prev
        }
        keepCopyRef.current = null
        swapToastRef.current = restored.catchUpMessage
        baselineRef.current = restored.state
        return { state: restored.state, isDemo: other.profile.displayName === 'Demo User' }
      })
      setHydration('settling')
    }).catch((error: unknown) => {
      if (!current()) return
      setAppData((prev) => {
        stashEdits(prev)
        return prev
      })
      setHydrationError(error instanceof Error ? error.message : 'Please reopen this page after browser storage is available.')
      setHydration('error')
    })
    return () => { active = false }
  }, [instant])

  // The user changed something before another copy turned up. Keep what they
  // see, keep the other copy for recovery, and only then save.
  useEffect(() => {
    if (hydration !== 'settling') return
    const keep = keepCopyRef.current
    let active = true
    // No copy to keep means we swapped to the other copy; saves then resume
    // and write it to both stores.
    ;(keep ? withTimeout(keepCopyForRecovery(keep)) : Promise.resolve()).then(() => {
      if (!active) return
      keepCopyRef.current = null
      setHydration('ready')
      if (!keep) {
        const message = swapToastRef.current
        swapToastRef.current = null
        if (message) showToast({ message, duration: 6000 })
        return
      }
      showToast({
        message: 'A newer saved copy turned up after you started editing. Your edits are kept, and so is that copy.',
        duration: 20_000,
        action: { label: 'Download that copy', onClick: () => downloadPlanner(keep, 'newer-copy') },
      })
    }).catch((error: unknown) => {
      if (!active) return
      setAppData((prev) => {
        if (prev.state && prev.state !== baselineRef.current) unsavedRef.current = prev.state
        return prev
      })
      setHydrationError(error instanceof Error ? error.message : 'A newer saved copy could not be kept.')
      setHydration('error')
    })
    return () => { active = false }
  }, [hydration])

  useEffect(() => {
    // The first attempt was already handled by the instant open.
    if (hydrationAttempt === 0 && instant) return
    // Retrying a stalled database must also have a deadline. Cancel the
    // expired load itself so a late read cannot repair over a later retry.
    const attempt = new AbortController()
    withTimeout(loadStateAsync(attempt.signal)).then((loaded) => {
      if (attempt.signal.aborted) return
      const restored = loaded ? reconcile(migrateState(loaded)) : null
      setAppData(prev => {
        // A different tab may have saved while the asynchronous mirror write
        // was pending. Never replace its newer storage event with our read.
        if (prev.state && (!restored || (prev.state.savedAt ?? 0) >= (restored.savedAt ?? 0))) return prev
        return { state: restored, isDemo: loaded?.profile.displayName === 'Demo User' }
      })
      setHydration('ready')
    }).catch((error: unknown) => {
      if (!attempt.signal.aborted) {
        attempt.abort()
        setHydrationError(error instanceof Error ? error.message : 'Please reopen this page after browser storage is available.')
        setHydration('error')
      }
    })
    return () => attempt.abort()
  }, [hydrationAttempt, instant])

  // Re-run catch-up if the tab stays open across a calendar-day boundary or
  // becomes visible again after being hidden — paydays / Jan 1 grants /
  // payouts can fire while the tab was idle. Tick is suspended while the tab
  // is hidden so we don't burn 1440 catch-ups/day in a background tab.
  useEffect(() => {
    let lastSyncedDay: string | null = null
    let interval: number | null = null
    const tick = () => {
      setAppData((prev) => {
        if (!prev.state) return prev
        // While saves are held the open already ran catch-up, and a change
        // here would read as a user edit. The next tick after the check runs.
        if (holdingRef.current) return prev
        const tz = prev.state.profile.timezone || 'America/New_York'
        const todayIso = getNowInZone(tz).isoDate
        if (todayIso === lastSyncedDay) return prev
        lastSyncedDay = todayIso
        const result = catchUpState(prev.state)
        // Always commit the reconciled state (appendCatchUpHistory returns
        // result.state even when !applied). catch-up can flip an elapsed
        // vacation to logged_past and advance lastSyncDate while emitting NO
        // balance event (e.g. all pools empty); discarding result.state here
        // would diverge from the cold-load path and re-process the vacation
        // forever. Only the toast is gated on a balance-changing event.
        if (result.applied) {
          setTimeout(() => {
            showToast({
              message: summarizeCatchUp(result.events),
              duration: 6000,
            })
          }, 0)
        }
        return { ...prev, state: appendCatchUpHistory(prev.state, result) }
      })
    }
    const startInterval = () => {
      if (interval !== null) return
      interval = window.setInterval(tick, 60_000)
    }
    const stopInterval = () => {
      if (interval === null) return
      window.clearInterval(interval)
      interval = null
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        tick()
        startInterval()
      } else {
        stopInterval()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    if (document.visibilityState === 'visible') startInterval()
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      stopInterval()
    }
  }, [])

  // Cross-tab sync: when another tab writes to the same key, pull the latest
  // state in so we don't blow away their changes on our next save.
  useEffect(() => {
    return subscribeToCrossTabUpdates((incoming) => {
      // Run the incoming snapshot through the same migration every other
      // ingestion path uses, so a payload missing a nested field migrateState
      // would backfill (timezone, payout anchors, per-vacation kind, …) can't
      // land raw and crash projection/catch-up. (No reconcile here — the
      // writing tab already reconciled before saving.)
      const migrated = migrateState(incoming)
      // Captured outside the updater so a repeated call decides the same way.
      const holding = holdingRef.current
      const base = baselineRef.current
      setAppData((prev) => {
        if (!prev.state) {
          lastPersistedRef.current = migrated
          return { state: migrated, isDemo: migrated.profile.displayName === 'Demo User' }
        }
        if ((migrated.savedAt ?? 0) < (prev.state.savedAt ?? 0)) return prev
        // Only react when the change actually came from elsewhere — guard on a
        // structural diff so an identical echo neither toasts nor triggers a
        // save.
        const same =
          JSON.stringify(prev.state.profile) === JSON.stringify(migrated.profile) &&
          JSON.stringify(prev.state.policy) === JSON.stringify(migrated.policy) &&
          JSON.stringify(prev.state.plannedVacations) ===
            JSON.stringify(migrated.plannedVacations) &&
          JSON.stringify(prev.state.bankHoursLog) === JSON.stringify(migrated.bankHoursLog)
        if (same) return prev
        // While saves are held, a snapshot from another tab is not a change
        // made here; and a change made here, not yet saved, must not vanish
        // under it, so it is kept for recovery.
        if (holding) {
          if (prev.state !== base) unsavedRef.current = prev.state
          baselineRef.current = migrated
        }
        // Point lastPersistedRef at the incoming snapshot so the save effect
        // does NOT write it straight back (which would re-stamp savedAt and
        // start a localStorage→IDB ping-pong between the two tabs).
        lastPersistedRef.current = migrated
        setTimeout(() => {
          showToast({
            message: 'Updated from another tab',
            duration: 5000,
          })
        }, 0)
        return { ...prev, state: migrated }
      })
    })
  }, [])

  useEffect(() => {
    // Persist only after both stores have been checked and catch-up succeeds.
    // Cross-tab snapshots point lastPersistedRef at the incoming state so they
    // do not produce an echo-save loop.
    if (hydration === 'ready' && state && state !== lastPersistedRef.current) {
      lastPersistedRef.current = state
      saveState(state)
    }
  }, [state, hydration])

  // After a move to the permanent address kept a second copy of a planner,
  // say so once (with that copy as a download) when the dashboard is up.
  const dashboardReady = hydration === 'ready' && state !== null
  useEffect(() => {
    if (!dashboardReady) return
    const t = window.setTimeout(showMoveNoticeOnce, 1000)
    return () => window.clearTimeout(t)
  }, [dashboardReady])

  // Dark mode only — light mode was removed. Always apply the dark class
  // regardless of any previously-stored theme value.
  useEffect(() => {
    document.documentElement.classList.add('dark')
  }, [])

  const setState = useCallback((newState: AppState) => {
    setAppData((prev) => ({ ...prev, state: newState }))
  }, [])

  const importState = useCallback((incoming: AppState) => {
    const migrated = migrateState(incoming)
    const reconciled = reconcile(migrated)
    const isDemoData = reconciled.profile.displayName === 'Demo User'
    setAppData({ state: reconciled, isDemo: isDemoData })
    // While the background check holds saves, the save effect writes this
    // once both stores have been read (an import counts as an edit there).
    if (!holdingRef.current) saveState(reconciled)
  }, [])

  const updateProfile = useCallback(
    (updates: Partial<AppState['profile']>) => {
      setAppData((prev) => {
        if (!prev.state) return prev
        const nextProfile = { ...prev.state.profile, ...updates }
        // A manual balance edit overrides whatever the catch-up engine
        // computed; anchor lastSyncDate to today so subsequent runs don't
        // re-apply paydays/grants the user just typed past. We deliberately
        // skip this for cosmetic edits (display name, timezone) so a
        // timezone change doesn't quietly suppress a pending catch-up.
        if (balancesChanged(prev.state.profile, nextProfile)) {
          const tz = nextProfile.timezone || 'America/New_York'
          const zonedToday = getNowInZone(tz).isoDate
          // Never let a manual edit move lastSyncDate BACKWARD (a rewound clock
          // or a TZ shift could make "today" earlier). Moving it back would let
          // catch-up re-apply already-booked paydays/payouts — e.g. re-zeroing
          // freshly-banked hours after a bank payout already fired this cycle.
          const prevSync = prev.state.profile.lastSyncDate
          nextProfile.lastSyncDate =
            prevSync && prevSync > zonedToday ? prevSync : zonedToday
          // Typed balances are as of now, before a payout dated today runs
          // (payouts follow the day's PTO), so leave today's payout pending.
          // Payouts are self-limiting (excess over cap, zero the bank), so a
          // balance typed after the payout is unaffected.
          if (payoutsSettledThrough(nextProfile) === zonedToday) {
            nextProfile.payoutsSettledThrough = format(addDays(parseISO(zonedToday), -1), 'yyyy-MM-dd')
          }
        }
        // Linked devices add their changes up; a typed balance has to be told
        // apart from paydays for that.
        return keepIfLoadable(prev, noteBalanceEdit(prev.state, { ...prev.state, profile: nextProfile }))
      })
    },
    [],
  )

  const updatePolicy = useCallback(
    (updates: Partial<AppState['policy']>) => {
      setAppData((prev) => {
        if (!prev.state) return prev
        return keepIfLoadable(prev, {
          ...prev.state,
          policy: { ...prev.state.policy, ...updates },
        })
      })
    },
    [],
  )

  const addVacation = useCallback((vacation: PlannedVacation) => {
    setAppData((prev) => {
      if (!prev.state) return prev
      // Overlapping planned entries merge (lib/plannedMerge has the rules).
      const plan = planAddition(prev.state, vacation)
      if (plan.kind === 'locked') {
        const { locked } = plan
        setTimeout(() => {
          showToast({
            message: `Not added: ${dateRange(locked.startDate, locked.endDate)} is locked. Unlock it first to change it.`,
            duration: 8000,
          })
        }, 0)
        return prev
      }
      if (plan.kind === 'merge') {
        const { startDate, endDate } = plan.merged
        const n = plan.overlapping.length
        setTimeout(() => {
          showToast({
            message:
              `Joined with ${n === 1 ? 'the time off' : `${n} plans`} already there: ${dateRange(startDate, endDate)}`,
            duration: 6000,
          })
        }, 0)
        return { ...prev, state: plan.state }
      }

      // Undo of an active trip must restore its exact dated draws, including
      // zero-draw shortages. Replaying those days against later accruals would
      // change history merely by deleting and undoing.
      const restoredDraw = (vacation.appliedDeductions ?? []).reduce((sum, row) => ({
        vacation: sum.vacation + row.drawn.vacation,
        sick: sum.sick + row.drawn.sick,
        bank: sum.bank + row.drawn.bank,
      }), {vacation:0,sick:0,bank:0})
      return { ...prev, state: { ...prev.state,
        profile: {...prev.state.profile,
          currentVacationHours:r2(prev.state.profile.currentVacationHours-restoredDraw.vacation),
          currentSickHours:r2(prev.state.profile.currentSickHours-restoredDraw.sick),
          currentBankHours:r2(prev.state.profile.currentBankHours-restoredDraw.bank)},
        plannedVacations: [...prev.state.plannedVacations, vacation] } }
    })
  }, [])

  const removeVacation = useCallback((id: string) => {
    setAppData((prev) => {
      if (!prev.state) return prev
      const entry = prev.state.plannedVacations.find((v) => v.id === id)
      if (entry && entry.kind === 'logged_past') {
        // Prefer the recorded per-pool breakdown so we credit back exactly the
        // pools that were debited (bank → bank, not bank → vacation). Older
        // entries lack debitedFrom, so fall back to the source-based refund.
        const refunded = entry.debitedFrom
          ? applyBreakdownRefund(prev.state, entry.debitedFrom)
          : applyRefund(
              prev.state,
              entry.actualHoursUsed ?? entry.hoursPerDay ?? prev.state.policy.hoursPerWorkDay,
              entry.hourSource || 'any',
            )
        return {
          ...prev,
          state: {
            ...prev.state,
            profile: {
              ...prev.state.profile,
              currentVacationHours: r2(refunded.vacation),
              currentSickHours: r2(refunded.sick),
              currentBankHours: r2(refunded.bank),
            },
            plannedVacations: prev.state.plannedVacations.filter((v) => v.id !== id),
          },
        }
      }
      const unbooked = unbookPlannedEntry(prev.state, id)
      return {
        ...prev,
        state: {
          ...unbooked,
          plannedVacations: unbooked.plannedVacations.filter((v) => v.id !== id),
        },
      }
    })
  }, [])

  const addPastAbsence = useCallback((vacation: PlannedVacation) => {
    setAppData((prev) => {
      if (!prev.state) return prev
      const base = unbookPlannedDates(prev.state, vacation.startDate, vacation.endDate)
      const hrs = vacation.actualHoursUsed ?? vacation.hoursPerDay ?? prev.state.policy.hoursPerWorkDay
      // Undo restores exactly what the removed entry actually drew. A
      // scheduled shortage can have requested 8h but drawn only 3h; replaying
      // the request as a new logged absence would create 5h of false debt.
      const debited = vacation.debitedFrom ? {
        drawn: vacation.debitedFrom,
        balances: {
          vacation: base.profile.currentVacationHours - vacation.debitedFrom.vacation,
          sick: base.profile.currentSickHours - vacation.debitedFrom.sick,
          bank: base.profile.currentBankHours - vacation.debitedFrom.bank,
        },
      } : applyDebit(base, hrs, vacation.hourSource || 'sick')
      // Record exactly which pools were drawn so a later delete/edit refunds
      // the same buckets instead of dumping everything back into vacation.
      const entry: PlannedVacation = {
        ...vacation,
        kind: 'logged_past',
        appliedDeductions: vacation.debitedFrom ? vacation.appliedDeductions : undefined,
        debitedFrom: debited.drawn,
      }
      return {
        ...prev,
        state: {
          ...base,
          profile: {
            ...base.profile,
            currentVacationHours: r2(debited.balances.vacation),
            currentSickHours: r2(debited.balances.sick),
            currentBankHours: r2(debited.balances.bank),
          },
          plannedVacations: [...base.plannedVacations, entry],
        },
      }
    })
  }, [])

  const removePastAbsence = removeVacation

  const adjustActualHours = useCallback((id: string, actualHoursUsed: number) => {
    setAppData((prev) => {
      if (!prev.state) return prev
      const entry = prev.state.plannedVacations.find((v) => v.id === id)
      if (!entry) return prev

      const effectiveTotal = entry.actualHoursUsed ?? (entry.hoursPerDay ?? prev.state.policy.hoursPerWorkDay) * countWorkDays(parseISO(entry.startDate), parseISO(entry.endDate), prev.state.policy)
      if (r2(actualHoursUsed) === r2(effectiveTotal)) return prev
      if (entry.kind !== 'logged_past') {
        const base = editPlanned(prev.state, id, {actualHoursUsed})
        const newEntries = base.plannedVacations.map((v) =>
          v.id === id ? { ...v, actualHoursUsed } : v,
        )
        return {
          ...prev,
          state: { ...base, plannedVacations: newEntries },
        }
      }

      // Fully unwind the original debit, then re-debit at the new hours. This
      // keeps `debitedFrom` exactly consistent with the new total (regardless
      // of whether hours went up or down) so a later delete refunds correctly.
      // Older entries with no debitedFrom fall back to the source-based refund.
      const refunded = entry.debitedFrom
        ? applyBreakdownRefund(prev.state, entry.debitedFrom)
        : applyRefund(
            prev.state,
            entry.actualHoursUsed ?? entry.hoursPerDay ?? prev.state.policy.hoursPerWorkDay,
            entry.hourSource || 'sick',
          )
      const refundedState: AppState = {
        ...prev.state,
        profile: {
          ...prev.state.profile,
          currentVacationHours: r2(refunded.vacation),
          currentSickHours: r2(refunded.sick),
          currentBankHours: r2(refunded.bank),
        },
      }
      // A sick day that borrowed vacation gives the vacation back first.
      const borrowed = entry.hourSource === 'sick' && (entry.debitedFrom?.vacation ?? 0) > 0
      const own = Math.min(actualHoursUsed, entry.debitedFrom?.sick ?? 0)
      const debited = borrowed
        ? {
            drawn: { sick: own, vacation: r2(actualHoursUsed - own), bank: 0 },
            balances: { sick: refunded.sick - own, vacation: refunded.vacation - (actualHoursUsed - own), bank: refunded.bank },
          }
        : applyDebit(refundedState, actualHoursUsed, entry.hourSource || 'sick')
      const newEntries = prev.state.plannedVacations.map((v) =>
        v.id === id ? { ...v, actualHoursUsed, debitedFrom: debited.drawn, appliedDeductions: undefined } : v,
      )
      return {
        ...prev,
        state: {
          ...prev.state,
          profile: {
            ...prev.state.profile,
            currentVacationHours: r2(debited.balances.vacation),
            currentSickHours: r2(debited.balances.sick),
            currentBankHours: r2(debited.balances.bank),
          },
          plannedVacations: newEntries,
        },
      }
    })
  }, [])

  const updateVacation = useCallback(
    (id: string, updates: Partial<PlannedVacation>) => {
      setAppData((prev) => {
        if (!prev.state) return prev
        return { ...prev, state: editPlanned(prev.state, id, updates) }
      })
    },
    [],
  )

  const addBankHours = useCallback((entry: BankHoursEntry) => {
    setAppData((prev) => {
      if (!prev.state) return prev
      const tz = prev.state.profile.timezone || 'America/New_York'
      const todayIso = getNowInZone(tz).isoDate
      const isFuture = entry.date > todayIso
      // Re-adding an entry a settled payout already covered (Undo after a
      // delete) must not credit hours the payout zeroed.
      const credit = !isFuture && !bankEntryPaidOut(prev.state, entry.date)
      const stamped: BankHoursEntry = { ...entry, appliedToBalance: !isFuture }
      return {
        ...prev,
        state: {
          ...prev.state,
          profile: {
            ...prev.state.profile,
            currentBankHours: credit
              ? prev.state.profile.currentBankHours + entry.hours
              : prev.state.profile.currentBankHours,
          },
          bankHoursLog: [...prev.state.bankHoursLog, stamped],
        },
      }
    })
  }, [])

  const removeBankHours = useCallback((id: string) => {
    setAppData((prev) => {
      if (!prev.state) return prev
      const entry = prev.state.bankHoursLog.find((e) => e.id === id)
      if (!entry) return prev
      // Only roll back the balance if the entry was actually credited.
      // Future-dated entries that never reached their date weren't applied,
      // so removing them shouldn't affect the running total.
      const wasApplied = entry.appliedToBalance !== false
      // If a settled bank payout already paid this entry's hours out, the
      // balance no longer holds them: subtracting again drove the bank
      // negative. Completed payouts aren't reopened (balance model).
      const paidOutSince = bankEntryPaidOut(prev.state, entry.date)
      return {
        ...prev,
        state: {
          ...prev.state,
          profile: {
            ...prev.state.profile,
            currentBankHours: wasApplied && !paidOutSince
              ? prev.state.profile.currentBankHours - entry.hours
              : prev.state.profile.currentBankHours,
          },
          bankHoursLog: prev.state.bankHoursLog.filter((e) => e.id !== id),
        },
      }
    })
  }, [])

  const toggleTheme = useCallback(() => {
    setAppData((prev) => {
      if (!prev.state) return prev
      return { ...prev, state: { ...prev.state, theme: prev.state.theme === 'dark' ? 'light' : 'dark' } }
    })
  }, [])

  const setShowTour = useCallback((show: boolean) => {
    setAppData((prev) => {
      if (!prev.state) return prev
      return { ...prev, state: { ...prev.state, showTour: show } }
    })
  }, [])

  const resetToSetup = useCallback(() => {
    clearState()
    setAppData({ state: null, isDemo: false })
    // A reset deliberately clears both stores, so a background check still
    // running has nothing left to protect: end the hold and ignore it, or
    // setup completed right after would be held and sent back to the wizard.
    if (holdingRef.current) {
      checkGenerationRef.current += 1
      holdingRef.current = false
      keepCopyRef.current = null
      setHydration('ready')
    }
  }, [])

  // Restore straight from the welcome screen (e.g. after clearing browser
  // data). Uses the same migrate → catch-up path as Settings → Data, but needs
  // no "replace your data?" confirmation because there is nothing to replace.
  const handleWelcomeRestore = useCallback((incoming: AppState) => {
    const reconciled = reconcile(migrateState(incoming))
    setAppData({ state: reconciled, isDemo: reconciled.profile.displayName === 'Demo User' })
    if (!holdingRef.current) saveState(reconciled)
    setTimeout(() => {
      showToast({ message: describeRestoredBackup(reconciled), duration: 6000 })
    }, 0)
  }, [])

  const handleSetupComplete = useCallback(
    (newState: AppState, demo: boolean) => {
      // They never saw the old look, so nothing moved for them.
      markNewLookKnown()
      setAppData({ state: newState, isDemo: demo })
      if (!holdingRef.current) saveState(newState)
    },
    [],
  )

  const swapPlan = useCallback((from: AppState | null, to: AppState) => {
    setAppData((prev) => (prev.state === from ? { state: to, isDemo: to.profile.displayName === 'Demo User' } : prev))
  }, [])
  const editPlan = useCallback((change: (s: AppState) => AppState) => {
    setAppData((prev) => (prev.state ? { ...prev, state: change(prev.state) } : prev))
  }, [])
  // After the saving effects above: it waits until they stored a merged plan.
  const linking = useLinking({ state, ready: hydration === 'ready', swap: swapPlan, edit: editPlan })

  const join = (plan: AppState | null) => linking.joining && (
    <LazyPanelBoundary onDismiss={() => linking.setJoining(null)}>
      <Suspense fallback={null}><JoinScreen state={plan} /></Suspense>
    </LazyPanelBoundary>
  )

  const recovery = unsavedDownload && (
    <div className="rounded-lg bg-white dark:bg-gray-900 p-3 text-sm text-gray-900 dark:text-gray-100" role="status">
      Recent edits may be missing from your saved planner.{' '}
      <button className="min-h-11 font-medium underline "
        onClick={() => downloadPlanner(unsavedDownload, 'unsaved-changes')}>Download unsaved changes</button>
    </div>
  )

  // Do not offer setup or editable stale data until both persistent stores
  // have been checked. A failed read must never look like a new account.
  if (hydration === 'loading' || hydration === 'error') {
    return (
      <main className="min-h-screen flex items-center justify-center p-6 bg-gray-50 dark:bg-[#0a0b0f] text-gray-900 dark:text-gray-100">
        {/* While loading, the card fades in only after a short delay: most
            planners open well within it, and a card that flashes for a moment
            reads as a slow start. It is in the DOM (and announced) at once. */}
        <section className={`max-w-md rounded-xl border border-gray-200 dark:border-gray-700/40 bg-white dark:bg-gray-900/60 p-6${hydration === 'loading' ? ' reveal-after-delay' : ''}`} aria-live="polite">
          <h1 className="text-xl font-semibold">{hydration === 'loading' ? 'Loading your saved planner' : 'Your saved planner needs attention'}</h1>
          <p className="mt-3 text-sm leading-relaxed text-gray-600 dark:text-gray-300">
            {hydration === 'loading' ? 'Checking both saved copies before opening your planner.' : `We couldn’t safely open your saved data. Your existing records have been left in place. ${hydrationError}`}
          </p>
          {recovery}
          {hydration === 'error' && <button className="mt-5 rounded-lg bg-blue-600 px-4 py-2 font-medium " onClick={() => { setAppData({ state: null, isDemo: false }); setHydration('loading'); setHydrationAttempt(n => n + 1) }}>Try again</button>}
        </section>
      </main>
    )
  }

  if (!state) {
    return (
      <LinkingContext.Provider value={LINKING ? linking : null}>
        {recovery}
        <SetupWizard onComplete={handleSetupComplete} onRestore={handleWelcomeRestore} />
        {join(null)}
      </LinkingContext.Provider>
    )
  }

  return (
    <AppContext.Provider
      value={{
        state,
        setState,
        importState,
        updateProfile,
        updatePolicy,
        addVacation,
        removeVacation,
        updateVacation,
        addPastAbsence,
        removePastAbsence,
        adjustActualHours,
        addBankHours,
        removeBankHours,
        toggleTheme,
        setShowTour,
        isDemo,
        resetToSetup,
      }}
    >
      <LinkingContext.Provider value={LINKING ? linking : null}>
        <div className="min-h-screen flex flex-col">
          <UpdateBanner />
          {recovery}
          <Dashboard />
        </div>
        {join(isDemo ? null : state)}
      </LinkingContext.Provider>
    </AppContext.Provider>
  )
}
