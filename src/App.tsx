import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppState, BankHoursEntry, PlannedVacation } from './lib/types'
import {
  loadStateAsync,
  saveState,
  clearState,
  subscribeToCrossTabUpdates,
  describeRestoredBackup,
  validateImportedState,
} from './lib/storage'
import { SetupWizard } from './components/SetupWizard'
import { Dashboard } from './components/Dashboard'
import { UpdateBanner } from './components/UpdateBanner'
import { AppContext } from './context'
import { catchUpState, summarizeCatchUp } from './lib/catchUp'
import { showToast } from './lib/toastBus'
import { getNowInZone } from './lib/timeUtils'
import { migrateState } from './lib/migrate'
import { applyDebit, applyRefund, applyBreakdownRefund } from './lib/balances'
import { unbookPlannedEntry, unbookPlannedDates, preparePlannedEdit } from './lib/plannedLedger'
import { bankPayoutDates, countWorkDays } from './lib/projection'
import { format, parseISO } from 'date-fns'
import { showMoveNoticeOnce } from './migration/moveNotice'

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


/** Apply a settings edit only if the result is something the loader accepts.
 *  An edit the loader would reject (a cleared date field, hours per day over
 *  24) would otherwise be saved and leave the app stuck on the recovery screen
 *  after a reload. A rejected edit leaves the field showing the old value. */
function keepIfLoadable<T extends { state: AppState | null }>(prev: T, next: AppState): T {
  if (prev.state && validateImportedState(prev.state) && !validateImportedState(next)) return prev
  return { ...prev, state: next }
}

export default function App() {
  const [{ state, isDemo }, setAppData] = useState<{ state: AppState | null; isDemo: boolean }>({ state: null, isDemo: false })
  const [hydration, setHydration] = useState<'loading' | 'ready' | 'error'>('loading')
  const [hydrationAttempt, setHydrationAttempt] = useState(0)
  const [hydrationError, setHydrationError] = useState('')
  const lastPersistedRef = useRef<AppState | null>(null)

  useEffect(() => {
    let active = true
    loadStateAsync().then((loaded) => {
      if (!active) return
      const restored = loaded ? reconcile(migrateState(loaded)) : null
      setAppData(prev => {
        // A different tab may have saved while the asynchronous mirror write
        // was pending. Never replace its newer storage event with our read.
        if (prev.state && (!restored || (prev.state.savedAt ?? 0) >= (restored.savedAt ?? 0))) return prev
        return { state: restored, isDemo: loaded?.profile.displayName === 'Demo User' }
      })
      setHydration('ready')
    }).catch((error: unknown) => {
      if (active) {
        setHydrationError(error instanceof Error ? error.message : 'Please reopen this page after browser storage is available.')
        setHydration('error')
      }
    })
    return () => { active = false }
  }, [hydrationAttempt])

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
    saveState(reconciled)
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
        }
        return keepIfLoadable(prev, { ...prev.state, profile: nextProfile })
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
      const newVacations = [...prev.state.plannedVacations]
      // Only auto-merge PLANNED entries with other overlapping PLANNED entries.
      // Never merge a logged_past entry (it already mutated balances) and never
      // merge across kind — doing so corrupts balances. logged_past incoming
      // entries don't come through addVacation, but guard anyway.
      const incomingKind = vacation.kind ?? 'planned'
      const overlapping =
        incomingKind === 'planned'
          ? newVacations.filter(
              (v) =>
                (v.kind ?? 'planned') === 'planned' &&
                v.startDate <= vacation.endDate &&
                v.endDate >= vacation.startDate,
            )
          : []

      // A locked trip is protected from edits; merging would silently move its
      // dates and change its hours and source. Refuse instead.
      const lockedOverlap = overlapping.find((v) => v.locked)
      if (lockedOverlap) {
        setTimeout(() => {
          showToast({
            message: `Not added: it overlaps your locked time off ${lockedOverlap.startDate} to ${lockedOverlap.endDate}. Unlock that entry first to change it.`,
            duration: 8000,
          })
        }, 0)
        return prev
      }

      if (overlapping.length > 0) {
        const allDates = [
          vacation.startDate,
          vacation.endDate,
          ...overlapping.flatMap((v) => [v.startDate, v.endDate]),
        ].sort()
        const mergedStart = allDates[0]
        const mergedEnd = allDates[allDates.length - 1]

        // Preserve data across the merge instead of discarding the overlapped
        // entries' fields. Notes are concatenated (distinct, joined with " · "),
        // hoursPerDay takes the MAX (an unset value means a full work day), and
        // most other fields prefer the incoming entry but fall back to any
        // overlapped value.
        const merged = [...overlapping, vacation]
        const notes = Array.from(
          new Set(
            merged
              .map((v) => v.note?.trim())
              .filter((n): n is string => !!n),
          ),
        )
        const mergedNote = notes.length > 0 ? notes.join(' · ') : undefined

        // One entry has one hours-per-day, so the merged range gets the largest:
        // every overlapped day is a day the user asked to have off, and taking
        // the smallest turned a full week added over a 2-hour appointment into
        // a week of 2-hour days. Unset means a full day, so it wins outright.
        const mergedHoursPerDay = merged.some((v) => v.hoursPerDay === undefined)
          ? undefined
          : Math.max(...merged.map((v) => v.hoursPerDay as number))
        const hoursSource =
          [vacation, ...overlapping].find((v) => v.hoursPerDay === mergedHoursPerDay) ?? vacation

        // Keep a consistent hourSource: prefer the incoming entry's. If the
        // overlapped entries used a different source, note it rather than
        // silently dropping it.
        const distinctSources = Array.from(new Set(merged.map((v) => v.hourSource)))
        const sourceNote =
          distinctSources.length > 1
            ? `sources merged: ${distinctSources.join(', ')}`
            : undefined
        const finalNote =
          sourceNote && mergedNote
            ? `${mergedNote} · ${sourceNote}`
            : sourceNote ?? mergedNote

        // Undo elapsed, recorded days before replacing overlapping plans.
        // The merged plan's current deduction is then derived exactly once.
        const unbooked = overlapping.reduce((current, entry) => unbookPlannedEntry(current, entry.id), prev.state)
        const firstOverlap = overlapping[0]
        const mergedEntry: PlannedVacation = {
          ...firstOverlap,
          ...vacation,
          startDate: mergedStart,
          endDate: mergedEnd,
          kind: 'planned',
          appliedDeductions: undefined,
          debitedFrom: undefined,
          note: finalNote,
          hoursPerDay: mergedHoursPerDay,
          // Partial-day times belong to the entry whose hours won (incoming
          // first); a full-day merge has none.
          timeOffStart: hoursSource.timeOffStart,
          timeOffEnd: hoursSource.timeOffEnd,
          customEmoji: vacation.customEmoji ?? firstOverlap.customEmoji,
        }

        const filtered = newVacations.filter((v) => !overlapping.includes(v))
        filtered.push(mergedEntry)
        setTimeout(() => {
          showToast({
            message:
              overlapping.length === 1
                ? `Merged with overlapping entry → ${mergedStart} to ${mergedEnd}`
                : `Merged with ${overlapping.length} overlapping entries → ${mergedStart} to ${mergedEnd}`,
            duration: 6000,
          })
        }, 0)
        return { ...prev, state: { ...unbooked, plannedVacations: filtered } }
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
        plannedVacations: [...newVacations, vacation] } }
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
        const base = preparePlannedEdit(prev.state, id, {actualHoursUsed})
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
      const debited = applyDebit(refundedState, actualHoursUsed, entry.hourSource || 'sick')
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
        const base = preparePlannedEdit(prev.state, id, updates)
        return {
          ...prev,
          state: {
            ...base,
            plannedVacations: base.plannedVacations.map((v) =>
              v.id === id ? { ...v, ...updates } : v,
            ),
          },
        }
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
      const stamped: BankHoursEntry = { ...entry, appliedToBalance: !isFuture }
      return {
        ...prev,
        state: {
          ...prev.state,
          profile: {
            ...prev.state.profile,
            currentBankHours: isFuture
              ? prev.state.profile.currentBankHours
              : prev.state.profile.currentBankHours + entry.hours,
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
      // If a bank payout already recorded after this entry's date paid its
      // hours out, the balance no longer holds them: subtracting again drove
      // the bank negative. Completed payouts aren't reopened (balance model).
      const syncedThrough = prev.state.profile.lastSyncDate ?? getNowInZone(prev.state.profile.timezone || 'America/New_York').isoDate
      const entryYear = Number(entry.date.slice(0, 4))
      const paidOutSince = bankPayoutDates(
        prev.state.policy,
        parseISO(prev.state.profile.lastPaydayDate),
        entryYear - 1,
        Number(syncedThrough.slice(0, 4)) + 1,
      ).some((d) => {
        const iso = format(d, 'yyyy-MM-dd')
        return iso > entry.date && iso <= syncedThrough
      })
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
  }, [])

  // Restore straight from the welcome screen (e.g. after clearing browser
  // data). Uses the same migrate → catch-up path as Settings → Data, but needs
  // no "replace your data?" confirmation because there is nothing to replace.
  const handleWelcomeRestore = useCallback((incoming: AppState) => {
    const reconciled = reconcile(migrateState(incoming))
    setAppData({ state: reconciled, isDemo: reconciled.profile.displayName === 'Demo User' })
    saveState(reconciled)
    setTimeout(() => {
      showToast({ message: describeRestoredBackup(reconciled), duration: 6000 })
    }, 0)
  }, [])

  const handleSetupComplete = useCallback(
    (newState: AppState, demo: boolean) => {
      setAppData({ state: newState, isDemo: demo })
      saveState(newState)
    },
    [],
  )

  // Do not offer setup or editable stale data until both persistent stores
  // have been checked. A failed read must never look like a new account.
  if (hydration !== 'ready') {
    return (
      <main className="min-h-screen flex items-center justify-center p-6 bg-slate-950 text-slate-100">
        {/* While loading, the card fades in only after a short delay: most
            planners open well within it, and a card that flashes for a moment
            reads as a slow start. It is in the DOM (and announced) at once. */}
        <section className={`max-w-md rounded-xl border border-slate-700 bg-slate-900 p-6${hydration === 'loading' ? ' reveal-after-delay' : ''}`} aria-live="polite">
          <h1 className="text-xl font-semibold">{hydration === 'loading' ? 'Loading your saved planner' : 'Your saved planner needs attention'}</h1>
          <p className="mt-3 text-sm leading-relaxed text-slate-300">
            {hydration === 'loading' ? 'Checking both saved copies before opening your planner.' : `We couldn’t safely open your saved data. Your existing records have been left in place. ${hydrationError}`}
          </p>
          {hydration === 'error' && <button className="mt-5 rounded-lg bg-cyan-700 px-4 py-2 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300" onClick={() => { setHydration('loading'); setHydrationAttempt(n => n + 1) }}>Try again</button>}
        </section>
      </main>
    )
  }

  if (!state) {
    return <SetupWizard onComplete={handleSetupComplete} onRestore={handleWelcomeRestore} />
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
      <div className="min-h-screen flex flex-col">
        <UpdateBanner />
        <Dashboard />
      </div>
    </AppContext.Provider>
  )
}
