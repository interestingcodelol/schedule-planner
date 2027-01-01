import { useMemo, useState } from 'react'
import { format, differenceInDays, parseISO } from 'date-fns'
import { useAppState } from '../context'
import { exportState, getLastExportTimestamp } from '../lib/storage'
import { showToast } from '../lib/toastBus'

const DEFAULT_REMINDER_DAYS = 30

/**
 * One line in the notes under the hours, shown when the plan hasn't been
 * saved to a file in a while: what is wrong, and the button that fixes it.
 * "Not now" hides it until the page is opened again; Settings > Data can
 * switch it off for good.
 */
export function BackupNag() {
  const { state, updateProfile } = useAppState()
  const [dismissed, setDismissed] = useState(false)

  const reminderDays =
    state.profile.backupReminderDays ?? DEFAULT_REMINDER_DAYS

  // Prefer the profile timestamp (synced into state), but fall back to the
  // standalone localStorage key written by every export path — so an export
  // done outside the normal profile-update flow still clears the chip.
  const lastExportIso = useMemo(() => {
    if (state.profile.lastExportDate) return state.profile.lastExportDate
    return getLastExportTimestamp()
  }, [state.profile.lastExportDate])

  const daysSince = useMemo(() => {
    if (!lastExportIso) return null
    try {
      return differenceInDays(new Date(), parseISO(lastExportIso))
    } catch {
      return null
    }
  }, [lastExportIso])

  const visible = useMemo(() => {
    if (state.profile.backupRemindersDisabled) return false
    if (dismissed) return false
    const hasMeaningfulData =
      state.plannedVacations.length > 0 ||
      (state.bankHoursLog?.length ?? 0) > 0
    if (!hasMeaningfulData) return false
    // First-time nag: never exported (no profile date AND no stored timestamp).
    if (!lastExportIso) return true
    if (daysSince === null) return false
    return daysSince >= reminderDays
  }, [
    state.profile.backupRemindersDisabled,
    lastExportIso,
    state.plannedVacations.length,
    state.bankHoursLog?.length,
    dismissed,
    daysSince,
    reminderDays,
  ])

  if (!visible) return null

  const handleBackup = () => {
    exportState(state)
    updateProfile({ lastExportDate: format(new Date(), 'yyyy-MM-dd') })
    showToast({ message: 'Backup downloaded' })
  }

  const action = 'font-semibold underline underline-offset-4 whitespace-nowrap'

  return (
    <div className="flex flex-wrap items-center gap-x-3 text-xs leading-snug text-gray-500 dark:text-gray-400 lg:shrink-0">
      <span>
        {daysSince === null
          ? 'Your plan has no backup yet.'
          : `Your last backup is ${daysSince} days old.`}
      </span>
      <button
        onClick={handleBackup}
        className={`${action} text-gray-900 dark:text-gray-100 max-sm:py-2`}
        title="Download a copy of your plan"
      >
        Save a copy
      </button>
      <button onClick={() => setDismissed(true)} className={`${action} max-sm:py-2`}>
        Not now
      </button>
    </div>
  )
}
