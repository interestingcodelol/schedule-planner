import { useRef, useState } from 'react'
import { format, isValid, parseISO } from 'date-fns'
import {
  Download,
  Upload,
  Trash2,
  RotateCcw,
  CalendarDays,
  History,
  ClipboardCopy,
  ClipboardPaste,
  Share2,
  ChevronRight,
} from 'lucide-react'
import { useAppState } from '../context'
import { PolicyEditor } from './PolicyEditor'
import { NumberInput } from './NumberInput'
import {
  exportState,
  parseImportedBackup,
  describeRestoredBackup,
  buildBackupJson,
  planBeforeNewLook,
  savePlanBeforeNewLook,
  backupFilename,
  markExported,
} from '../lib/storage'
import { generateDemoState } from '../lib/demoData'
import { COMMON_TIMEZONES } from '../lib/timeUtils'
import { Sheet } from './Sheet'
import { downloadIcal, DEFAULT_ICAL_OPTIONS, type IcalExportOptions } from '../lib/icalExport'
import { showToast } from '../lib/toastBus'
import { LinkingPanel } from '../linking/LinkingPanel'
import { keepCopy } from '../linking/store'
import { useLink } from '../linking/useLinking'

const isIsoDate = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v) && isValid(parseISO(v))

type Tab = 'profile' | 'policy' | 'devices' | 'data' | 'help'

type Props = {
  onClose: () => void
  /** The tab to open on. */
  first?: Tab
  /** True while there is a change the person hasn't read about yet. */
  isNew?: boolean
  onWhatsNew?: () => void
  onTour?: () => void
}

export function SettingsModal({
  onClose,
  first = 'profile',
  isNew = false,
  onWhatsNew,
  onTour,
}: Props) {
  const { state, importState, updateProfile, updatePolicy, resetToSetup } = useAppState()
  const link = useLink()
  const [activeTab, setActiveTab] = useState<Tab>(first)
  const [confirmReset, setConfirmReset] = useState(false)
  const [confirmClear, setConfirmClear] = useState(0)
  const [importError, setImportError] = useState('')
  const [showIcalOptions, setShowIcalOptions] = useState(false)
  const [icalOptions, setIcalOptions] = useState<IcalExportOptions>(DEFAULT_ICAL_OPTIONS)
  const [showHistory, setShowHistory] = useState(false)
  const [showPaste, setShowPaste] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Feature-detect file sharing (mobile Safari/Chrome) so the Share button
  // only appears where it actually works.
  //
  // navigator.canShare({ files }) only validates the payload *shape*, not that
  // a working OS share target exists. Desktop Chrome returns true here yet
  // navigator.share() then rejects (no native share sheet for files), which is
  // what surfaced the "Sharing was not available" error. The native share sheet
  // only reliably works on phones/tablets, so also require a touch-primary /
  // mobile context — desktop falls back to Export / Copy.
  const isMobileShareDevice =
    typeof navigator !== 'undefined' &&
    ((navigator as { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile === true ||
      (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true))

  const canShareFiles =
    isMobileShareDevice &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function' &&
    (() => {
      try {
        return navigator.canShare({
          files: [new File(['{}'], 'probe.json', { type: 'application/json' })],
        })
      } catch {
        return false
      }
    })()

  const canCopy =
    typeof navigator !== 'undefined' &&
    !!navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'

  const [before] = useState(planBeforeNewLook)

  const handleJsonExport = () => {
    exportState(state)
    updateProfile({ lastExportDate: format(new Date(), 'yyyy-MM-dd') })
    showToast({ message: 'Backup downloaded' })
  }

  const handleCopyBackup = async () => {
    try {
      await navigator.clipboard.writeText(buildBackupJson(state))
      markExported()
      updateProfile({ lastExportDate: format(new Date(), 'yyyy-MM-dd') })
      showToast({ message: 'Backup copied. Paste it into an email to yourself.' })
    } catch {
      showToast({
        message: 'Could not copy to clipboard. Use Export or Share instead.',
        duration: 6000,
      })
    }
  }

  const handleShareBackup = async () => {
    try {
      const file = new File([buildBackupJson(state)], backupFilename(), {
        type: 'application/json',
      })
      await navigator.share({
        files: [file],
        title: 'Schedule Planner backup',
        text: 'My Schedule Planner backup. Open Settings → Data to restore it.',
      })
      markExported()
      updateProfile({ lastExportDate: format(new Date(), 'yyyy-MM-dd') })
    } catch (err) {
      // AbortError = user dismissed the share sheet; stay silent for that.
      if (err instanceof DOMException && err.name === 'AbortError') return
      showToast({
        message: 'Sharing was not available. Use Export or Copy instead.',
        duration: 6000,
      })
    }
  }

  /** Single restore path shared by file upload and pasted text. Confirms,
   *  routes through the existing importState callback, and reports a summary. */
  const applyRestore = (raw: string) => {
    const result = parseImportedBackup(raw)
    if (!result.ok) {
      setImportError(result.error)
      showToast({ message: result.error, duration: 7000 })
      return false
    }
    const linked = link?.view.linked === true
    if (
      !window.confirm(
        linked
          ? 'This will replace your plan on every linked device. The plan you have now is saved in Settings, Devices. Continue?'
          : 'This will replace all your current data. Continue?',
      )
    ) {
      return false
    }
    if (linked) void keepCopy(state).catch(() => {})
    importState(result.state)
    setImportError('')
    showToast({ message: describeRestoredBackup(result.state), duration: 6000 })
    return true
  }

  const handleIcalExport = () => {
    try {
      // Not a backup: a calendar file can't be restored, so it must not reset
      // the backup reminder or the "Last backup" date.
      const filename = downloadIcal(state, icalOptions)
      showToast({ message: `Calendar file saved: ${filename}`, duration: 5000 })
    } catch (error) {
      showToast({
        message:
          error instanceof Error ? error.message : 'Calendar export failed. Please try again.',
        duration: 10000,
      })
    }
  }

  const toggleIcal = (key: keyof IcalExportOptions) => {
    setIcalOptions((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    const reader = new FileReader()
    reader.onload = (ev) => {
      applyRestore((ev.target?.result as string) ?? '')
    }
    reader.onerror = () => {
      const msg = 'Could not read that file. Try the paste option instead.'
      setImportError(msg)
      showToast({ message: msg, duration: 6000 })
    }
    reader.readAsText(file)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handlePasteRestore = () => {
    if (applyRestore(pasteText)) {
      setPasteText('')
      setShowPaste(false)
    }
  }

  const handleResetDemo = () => {
    if (confirmReset) {
      importState(generateDemoState())
      setConfirmReset(false)
    } else {
      setConfirmReset(true)
    }
  }

  const handleClearAll = () => {
    if (confirmClear === 0) {
      setConfirmClear(1)
    } else if (confirmClear === 1) {
      setConfirmClear(2)
    } else {
      resetToSetup()
    }
  }

  const tabs = [
    { id: 'profile' as const, label: 'Profile' },
    { id: 'policy' as const, label: 'Policy' },
    ...(link ? [{ id: 'devices' as const, label: 'Devices' }] : []),
    { id: 'data' as const, label: 'Data' },
    { id: 'help' as const, label: 'Help' },
  ]

  const inputClass =
    'w-full min-h-12 px-3.5 text-base bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent'

  return (
    <Sheet
      title="Settings"
      onClose={onClose}
      tall
      top={
        <div
          className="flex px-2 border-b border-gray-200/80 dark:border-gray-700/60 shrink-0"
          role="tablist"
        >
          {tabs.map((tab) => (
            <button
              key={tab.id}
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex-1 h-11 -mb-px text-sm font-semibold border-b-2 transition-colors ${
                activeTab === tab.id
                  ? 'text-blue-600 dark:text-blue-400 border-blue-600 dark:border-blue-400'
                  : 'text-gray-500 dark:text-gray-400 border-transparent hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              {tab.label}
              {tab.id === 'help' && isNew && (
                <span
                  className="inline-block w-2 h-2 ml-1.5 align-middle rounded-full bg-blue-500"
                  aria-hidden
                />
              )}
            </button>
          ))}
        </div>
      }
    >
      {activeTab === 'profile' && (
        <div className="space-y-5">
          <div>
            <label className="block text-sm text-gray-500 dark:text-gray-400 mb-1.5 font-medium">
              Name
            </label>
            <input
              type="text"
              value={state.profile.displayName}
              onChange={(e) => updateProfile({ displayName: e.target.value })}
              className={inputClass}
            />
          </div>
          <div>
            <label className="block text-sm text-gray-500 dark:text-gray-400 mb-1.5 font-medium">
              First work day
            </label>
            <input
              type="date"
              value={state.profile.hireDate}
              onChange={(e) => {
                // A cleared field sends ''; keep the saved date instead.
                if (isIsoDate(e.target.value)) updateProfile({ hireDate: e.target.value })
              }}
              max={format(new Date(), 'yyyy-MM-dd')}
              className={inputClass}
            />
          </div>
          <p className="text-[13px] text-gray-400 leading-relaxed">
            Your hours after your last payday. Days off you planned come off by themselves, so don’t
            take them off here too.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-sm text-gray-500 dark:text-gray-400 mb-1.5 font-medium">
                Vacation hours
              </label>
              <NumberInput
                step="0.01"
                min="0"
                value={state.profile.currentVacationHours}
                onValue={(hours) => {
                  // Not below zero, the same rule as the setup wizard.
                  if (hours >= 0) updateProfile({ currentVacationHours: hours })
                }}
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-sm text-gray-500 dark:text-gray-400 mb-1.5 font-medium">
                Sick hours
              </label>
              <NumberInput
                step="0.01"
                min="0"
                value={state.profile.currentSickHours}
                onValue={(hours) => {
                  // Not below zero, the same rule as the setup wizard.
                  if (hours >= 0) updateProfile({ currentSickHours: hours })
                }}
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-sm text-gray-500 dark:text-gray-400 mb-1.5 font-medium">
                Bank hours
              </label>
              <NumberInput
                step="0.01"
                min="0"
                value={state.profile.currentBankHours}
                onValue={(hours) => {
                  // Not below zero, the same rule as the setup wizard.
                  if (hours >= 0) updateProfile({ currentBankHours: hours })
                }}
                className={inputClass}
              />
            </div>
          </div>
          <div>
            <label className="block text-sm text-gray-500 dark:text-gray-400 mb-1.5 font-medium">
              Last payday
            </label>
            <input
              type="date"
              value={state.profile.lastPaydayDate}
              onChange={(e) => {
                if (isIsoDate(e.target.value)) updateProfile({ lastPaydayDate: e.target.value })
              }}
              max={format(new Date(), 'yyyy-MM-dd')}
              className={inputClass}
            />
          </div>
          <div>
            <label className="block text-sm text-gray-500 dark:text-gray-400 mb-1.5 font-medium">
              Time zone
            </label>
            <select
              value={
                COMMON_TIMEZONES.some((tz) => tz.value === state.profile.timezone)
                  ? state.profile.timezone
                  : '__other__'
              }
              onChange={(e) => {
                if (e.target.value === '__other__') return
                updateProfile({ timezone: e.target.value })
              }}
              className={inputClass}
            >
              {COMMON_TIMEZONES.map((tz) => (
                <option key={tz.value} value={tz.value}>
                  {tz.label}
                </option>
              ))}
              {!COMMON_TIMEZONES.some((tz) => tz.value === state.profile.timezone) && (
                <option value="__other__">{state.profile.timezone} (current)</option>
              )}
            </select>
            <p className="mt-1.5 text-[13px] text-gray-500 dark:text-gray-400">
              It decides when your day begins.
            </p>
          </div>
        </div>
      )}

      {activeTab === 'policy' && (
        <PolicyEditor policy={state.policy} onChange={(policy) => updatePolicy(policy)} />
      )}

      {activeTab === 'help' && (
        <div className="divide-y divide-gray-200/60 dark:divide-gray-700/40 -my-3">
          {[
            {
              label: "What's new",
              detail: isNew ? 'There is something new' : 'The latest changes',
              open: onWhatsNew,
            },
            { label: 'Show me around', detail: 'A short tour of the planner', open: onTour },
          ].map((row) => (
            <button
              key={row.label}
              onClick={row.open}
              aria-label={row.label}
              className="w-full flex items-center justify-between gap-3 py-3.5 text-left group"
            >
              <span>
                <span className="block text-sm font-semibold">{row.label}</span>
                <span className="block text-sm text-gray-500 dark:text-gray-400">{row.detail}</span>
              </span>
              <ChevronRight className="w-5 h-5 text-gray-400 shrink-0" aria-hidden />
            </button>
          ))}
        </div>
      )}

      {activeTab === 'devices' && <LinkingPanel />}

      {activeTab === 'data' && (
        <div className="space-y-5">
          <div>
            <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">
              Your backup
            </h3>
            <p className="text-[13px] text-gray-500 dark:text-gray-400 mb-3 leading-snug text-pretty">
              One file with everything in it. Mail it to yourself, open it on another device, and
              your planner is there as you left it.
            </p>
            <div className="space-y-2.5">
              <button
                onClick={handleJsonExport}
                className="w-full flex items-center gap-2.5 px-5 py-3 text-sm font-semibold bg-blue-600 hover:bg-blue-500 active:scale-[0.98] text-white rounded-xl transition-all duration-150"
                title="Save a JSON file you can re-import on any device"
              >
                <Download className="w-4 h-4" />
                Download a backup
              </button>

              <div
                className={`grid gap-2.5 ${
                  canCopy && canShareFiles ? 'sm:grid-cols-2' : 'grid-cols-1'
                }`}
              >
                {canCopy && (
                  <button
                    onClick={handleCopyBackup}
                    className="w-full flex items-center gap-2.5 px-5 py-3 text-sm bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl hover:bg-gray-100 dark:hover:bg-gray-700/60 transition-colors duration-150"
                    title="Copy the backup so you can paste it into an email"
                  >
                    <ClipboardCopy className="w-4 h-4 shrink-0" />
                    Copy it
                  </button>
                )}
                {canShareFiles && (
                  <button
                    onClick={handleShareBackup}
                    className="w-full flex items-center justify-center gap-2 px-4 py-3 text-sm bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl hover:bg-gray-100 dark:hover:bg-gray-700/60 transition-colors duration-150"
                    title="Share or email the backup file"
                  >
                    <Share2 className="w-4 h-4 shrink-0" />
                    Send it to yourself
                  </button>
                )}
              </div>

              {before && (
                <button
                  onClick={() => savePlanBeforeNewLook(before)}
                  className="min-h-11 px-1 text-left text-sm font-medium text-blue-600 dark:text-blue-400 rounded-lg"
                >
                  Save your plan from before the new look
                </button>
              )}

              <div className="border-t border-gray-200/60 dark:border-gray-700/40 pt-2.5 space-y-2.5">
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full flex items-center gap-2.5 px-5 py-3 text-sm bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl hover:bg-gray-100 dark:hover:bg-gray-700/60 transition-colors duration-150"
                >
                  <Upload className="w-4 h-4" />
                  Restore from a file
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  onChange={handleImport}
                  className="hidden"
                />

                <button
                  onClick={() => setShowPaste((v) => !v)}
                  className="w-full flex items-center justify-between gap-2.5 px-5 py-3 text-sm bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl hover:bg-gray-100 dark:hover:bg-gray-700/60 transition-colors duration-150"
                  aria-expanded={showPaste}
                >
                  <span className="flex items-center gap-2.5">
                    <ClipboardPaste className="w-4 h-4" />
                    Restore from pasted text
                  </span>
                  <span className="text-[13px] text-gray-400">{showPaste ? 'Hide' : 'Show'}</span>
                </button>
                <div className="collapsible" data-open={showPaste}>
                  <div className="collapsible-inner">
                    <div className="rounded-xl bg-gray-50 dark:bg-gray-800/40 p-3 space-y-2.5 border border-gray-200/60 dark:border-gray-700/40">
                      <p className="text-[13px] text-gray-500 dark:text-gray-400 leading-snug">
                        Emailed yourself the backup? Open it, copy everything, and paste it below.
                      </p>
                      <textarea
                        value={pasteText}
                        onChange={(e) => setPasteText(e.target.value)}
                        rows={5}
                        placeholder="Paste your backup here"
                        className="w-full px-3 py-2 text-[13px] font-mono bg-white dark:bg-gray-900/60 border border-gray-200 dark:border-gray-700/60 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-y"
                        spellCheck={false}
                      />
                      <button
                        onClick={handlePasteRestore}
                        disabled={!pasteText.trim()}
                        className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold bg-blue-600 hover:bg-blue-500 active:scale-[0.98] text-white rounded-xl transition-all duration-150 disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100"
                      >
                        <ClipboardPaste className="w-4 h-4" />
                        Restore from pasted text
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {importError && <p className="text-red-400 text-sm">{importError}</p>}
              {state.profile.lastExportDate && (
                <p className="text-[13px] text-gray-500 dark:text-gray-400">
                  Last backup: {format(parseISO(state.profile.lastExportDate), 'MMM d, yyyy')}
                </p>
              )}
            </div>
          </div>

          <div className="border-t border-gray-200/60 dark:border-gray-700/40 pt-5">
            <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">
              Your calendar app
            </h3>
            <p className="text-[13px] text-gray-500 dark:text-gray-400 mb-3 leading-snug text-pretty">
              A file for Outlook, Google or Apple Calendar. It’s a copy of today, so later changes
              don’t follow. Import it into a calendar of its own, and empty only that one before you
              import again.
            </p>
            <div className="space-y-2.5">
              <button
                onClick={() => setShowIcalOptions((v) => !v)}
                className="w-full flex items-center justify-between gap-2.5 px-5 py-3 text-sm bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl hover:bg-gray-100 dark:hover:bg-gray-700/60 transition-colors duration-150"
                aria-expanded={showIcalOptions}
              >
                <span className="flex items-center gap-2.5">
                  <CalendarDays className="w-4 h-4" />
                  What to include
                </span>
                <span className="text-[13px] text-gray-400">
                  {showIcalOptions ? 'Hide' : 'Show'}
                </span>
              </button>
              <div className="collapsible" data-open={showIcalOptions}>
                <div className="collapsible-inner">
                  <div className="rounded-xl bg-gray-50 dark:bg-gray-800/40 p-4 space-y-2 border border-gray-200/60 dark:border-gray-700/40">
                    <IcalToggle
                      label="Time off you planned"
                      checked={icalOptions.includePlannedTimeOff}
                      onChange={() => toggleIcal('includePlannedTimeOff')}
                    />
                    <IcalToggle
                      label="Days off you’ve had"
                      checked={icalOptions.includeLoggedPast}
                      onChange={() => toggleIcal('includeLoggedPast')}
                    />
                    <IcalToggle
                      label="Holidays"
                      checked={icalOptions.includeHolidays}
                      onChange={() => toggleIcal('includeHolidays')}
                    />
                    <IcalToggle
                      label="Paydays, with the hours they add"
                      checked={icalOptions.includePaydays}
                      onChange={() => toggleIcal('includePaydays')}
                    />
                    <IcalToggle
                      label="The day hours over the limit are paid out"
                      checked={icalOptions.includeCarryoverPayout}
                      onChange={() => toggleIcal('includeCarryoverPayout')}
                    />
                    <IcalToggle
                      label="When bank hours are paid out"
                      checked={icalOptions.includeBankWindow}
                      onChange={() => toggleIcal('includeBankWindow')}
                    />
                    <IcalToggle
                      label="Work anniversaries"
                      checked={icalOptions.includeAnniversaries}
                      onChange={() => toggleIcal('includeAnniversaries')}
                    />
                    <div className="flex items-center justify-between pt-2 border-t border-gray-200/60 dark:border-gray-700/40">
                      <label
                        htmlFor="ical-years"
                        className="text-sm text-gray-600 dark:text-gray-300"
                      >
                        Years ahead
                      </label>
                      <input
                        id="ical-years"
                        type="number"
                        min="1"
                        max="5"
                        value={icalOptions.yearsAhead}
                        onChange={(e) =>
                          setIcalOptions((prev) => ({
                            ...prev,
                            yearsAhead: Math.max(1, Math.min(5, Number(e.target.value) || 1)),
                          }))
                        }
                        className="w-16 px-2 py-1 text-sm tabular-nums text-right bg-white dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>
                  </div>
                </div>
              </div>
              <button
                onClick={handleIcalExport}
                className="w-full flex items-center gap-2.5 px-5 py-3 text-sm font-semibold bg-blue-600 hover:bg-blue-500 active:scale-[0.98] text-white rounded-xl transition-all duration-150"
                title="Download .ics file"
              >
                <CalendarDays className="w-4 h-4" />
                Download for your calendar
              </button>
            </div>
          </div>

          <div className="border-t border-gray-200/60 dark:border-gray-700/40 pt-5">
            <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-3">
              Backup reminder
            </h3>
            <div className="space-y-3">
              <label className="flex items-center justify-between gap-2 text-sm text-gray-600 dark:text-gray-300">
                <span>Remind me after</span>
                <span className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min="1"
                    max="365"
                    value={state.profile.backupReminderDays ?? 30}
                    onChange={(e) =>
                      updateProfile({
                        backupReminderDays: Math.max(
                          1,
                          Math.min(365, Number(e.target.value) || 30),
                        ),
                      })
                    }
                    className="w-16 px-2 py-1 text-sm tabular-nums text-right bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <span className="text-sm text-gray-500 dark:text-gray-400">days</span>
                </span>
              </label>
              <label className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300">
                <input
                  type="checkbox"
                  checked={!!state.profile.backupRemindersDisabled}
                  onChange={(e) => updateProfile({ backupRemindersDisabled: e.target.checked })}
                  className="w-4 h-4 rounded accent-blue-500"
                />
                Don’t remind me
              </label>
            </div>
          </div>

          <div className="border-t border-gray-200/60 dark:border-gray-700/40 pt-5">
            <button
              onClick={() => setShowHistory((v) => !v)}
              className="w-full flex items-center justify-between text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2"
              aria-expanded={showHistory}
            >
              <span className="flex items-center gap-2">
                <History className="w-4 h-4" />
                What was added while you were away
              </span>
              <span className="text-[13px] text-gray-400">
                {state.catchUpHistory?.length ? `${state.catchUpHistory.length}, ` : ''}
                {showHistory ? 'Hide' : 'Show'}
              </span>
            </button>
            <div className="collapsible" data-open={showHistory}>
              <div className="collapsible-inner">
                <div className="rounded-xl bg-gray-50 dark:bg-gray-800/40 p-3 max-h-[260px] overflow-y-auto scroll-panel border border-gray-200/60 dark:border-gray-700/40">
                  {state.catchUpHistory && state.catchUpHistory.length > 0 ? (
                    <div className="space-y-3">
                      {state.catchUpHistory.map((entry, i) => (
                        <div key={i} className="text-[13px]">
                          <div className="flex items-center justify-between text-gray-500 dark:text-gray-400 font-semibold">
                            <span>{format(parseISO(entry.ranOn), 'MMM d, yyyy')}</span>
                            <span className="text-[13px]">
                              synced through {format(parseISO(entry.syncedTo), 'MMM d')}
                            </span>
                          </div>
                          <div className="text-gray-700 dark:text-gray-300 mt-0.5">
                            {entry.summary}
                          </div>
                          {entry.events.length > 0 && (
                            <ul className="mt-1 ml-2 text-gray-500 dark:text-gray-400 space-y-0.5">
                              {entry.events.slice(0, 6).map((e, j) => (
                                <li key={j} className="truncate">
                                  {format(parseISO(e.date), 'MMM d')} · {e.label}{' '}
                                  <span className="tabular-nums">
                                    ({e.delta > 0 ? '+' : ''}
                                    {Number.isInteger(e.delta) ? e.delta : e.delta.toFixed(2)})
                                  </span>
                                </li>
                              ))}
                              {entry.events.length > 6 && (
                                <li className="italic">… and {entry.events.length - 6} more</li>
                              )}
                            </ul>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[13px] text-gray-500 dark:text-gray-400 text-center py-2">
                      Nothing yet. Paydays and finished trips show here once the planner has counted
                      them.
                    </p>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="border-t border-gray-200/60 dark:border-gray-700/40 pt-5">
            <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-3">
              Start over
            </h3>
            <div className="space-y-2.5">
              <button
                onClick={handleResetDemo}
                className="w-full flex items-center gap-2.5 px-5 py-3 text-sm bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl hover:bg-gray-100 dark:hover:bg-gray-700/60 transition-colors duration-150"
              >
                <RotateCcw className="w-4 h-4" />
                {confirmReset ? 'Click again to confirm' : 'Replace it with the demo'}
              </button>
              <button
                onClick={handleClearAll}
                className={`w-full flex items-center gap-2.5 px-5 py-3 text-sm border rounded-xl transition-colors duration-150 ${
                  confirmClear > 0
                    ? 'bg-red-50 dark:bg-red-900/20 border-red-300 dark:border-red-700/60 text-red-600 dark:text-red-400'
                    : 'bg-gray-50 dark:bg-gray-800/60 border-gray-200 dark:border-gray-700/60 hover:bg-gray-100 dark:hover:bg-gray-700/60'
                }`}
              >
                <Trash2 className="w-4 h-4" />
                {confirmClear === 0
                  ? 'Delete everything'
                  : confirmClear === 1
                    ? 'Click again to confirm'
                    : 'Last time: delete everything'}
              </button>
            </div>
          </div>
        </div>
      )}
    </Sheet>
  )
}

function IcalToggle({
  label,
  checked,
  onChange,
}: {
  label: string
  checked: boolean
  onChange: () => void
}) {
  return (
    <label className="flex items-center gap-2.5 text-sm text-gray-600 dark:text-gray-300 cursor-pointer">
      <input
        type="checkbox"
        checked={checked}
        onChange={onChange}
        className="w-4 h-4 rounded accent-blue-500"
      />
      {label}
    </label>
  )
}
