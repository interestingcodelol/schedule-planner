import { useRef, useState } from 'react'
import { addDays, format, isBefore, differenceInDays, parseISO, startOfDay } from 'date-fns'
import { ArrowRight, ArrowLeft, Upload, ClipboardPaste } from 'lucide-react'
import type { AppState } from '../lib/types'
import { defaultPolicy } from '../lib/defaultPolicy'
import { generateDemoState } from '../lib/demoData'
import { parseImportedBackup, CURRENT_VERSION } from '../lib/storage'
import { useLink } from '../linking/useLinking'

type Props = {
  onComplete: (state: AppState, isDemo: boolean) => void
  /** Restore a parsed, validated backup. When provided, the welcome screen
   *  offers "Restore from a backup" so someone whose browser data was cleared
   *  can get straight back in without setting up or loading the demo first. */
  onRestore?: (state: AppState) => void
}

/** Step 3 is the restore screen; 0–2 are the welcome/setup steps. */
const RESTORE_STEP = 3

export function SetupWizard({ onComplete, onRestore }: Props) {
  const link = useLink()
  const [step, setStep] = useState(0)
  const [restoreError, setRestoreError] = useState('')
  const [pasteText, setPasteText] = useState('')
  const [dragging, setDragging] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const restoreFromText = (raw: string): boolean => {
    const result = parseImportedBackup(raw)
    if (!result.ok) {
      setRestoreError(result.error)
      return false
    }
    setRestoreError('')
    document.documentElement.classList.add('dark')
    onRestore?.(result.state)
    return true
  }

  const restoreFromFile = (file: File | undefined) => {
    if (!file) return
    file.text().then(
      (text) => restoreFromText(text),
      () => setRestoreError('Could not read that file. Try pasting the backup text instead.'),
    )
  }
  const [displayName, setDisplayName] = useState('')
  const [hireDate, setHireDate] = useState('')
  const [vacationHours, setVacationHours] = useState('')
  const [sickHours, setSickHours] = useState('')
  const [bankHours, setBankHours] = useState('')
  const [lastPayday, setLastPayday] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})

  const handleDemo = () => {
    const demoState = generateDemoState()
    document.documentElement.classList.add('dark')
    onComplete(demoState, true)
  }

  const validateStep2 = (): boolean => {
    const newErrors: Record<string, string> = {}
    const today = startOfDay(new Date())

    if (!hireDate) {
      newErrors.hireDate = 'Fill in the day you started'
    } else {
      const parsed = parseISO(hireDate)
      if (!isBefore(parsed, today)) {
        newErrors.hireDate = 'This day is still to come'
      }
    }

    if (!vacationHours && vacationHours !== '0') {
      newErrors.vacationHours = 'Fill in your vacation hours'
    } else if (isNaN(Number(vacationHours)) || Number(vacationHours) < 0) {
      newErrors.vacationHours = 'Fill in a number, 0 or more'
    }

    if (sickHours && (isNaN(Number(sickHours)) || Number(sickHours) < 0)) {
      newErrors.sickHours = 'Fill in a number, 0 or more'
    }

    if (bankHours && (isNaN(Number(bankHours)) || Number(bankHours) < 0)) {
      newErrors.bankHours = 'Fill in a number, 0 or more'
    }

    if (!lastPayday) {
      newErrors.lastPayday = 'Fill in your last payday'
    } else {
      const parsed = parseISO(lastPayday)
      const daysDiff = differenceInDays(today, parsed)
      if (daysDiff > 21) {
        newErrors.lastPayday = 'That’s more than 21 days ago. Fill in the newest one'
      }
      if (daysDiff < 0) {
        newErrors.lastPayday = 'This day is still to come'
      }
    }

    setErrors(newErrors)
    return Object.keys(newErrors).length === 0
  }

  const handleFinish = () => {
    const detectedTz = (() => {
      try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York'
      } catch {
        return 'America/New_York'
      }
    })()
    const state: AppState = {
      profile: {
        displayName: displayName || 'User',
        hireDate,
        currentVacationHours: Number(vacationHours),
        currentSickHours: Number(sickHours) || 0,
        currentBankHours: Number(bankHours) || 0,
        lastPaydayDate: lastPayday,
        timezone: detectedTz,
        // The user just keyed in their balances, so they're current as of
        // now — don't let the first catch-up re-apply paydays/grants from
        // before this moment.
        lastSyncDate: format(new Date(), 'yyyy-MM-dd'),
        // A payout dated today still runs after today (payouts follow the
        // day's PTO); the balances typed are from before it.
        payoutsSettledThrough: format(addDays(new Date(), -1), 'yyyy-MM-dd'),
      },
      policy: { ...defaultPolicy },
      plannedVacations: [],
      bankHoursLog: [],
      theme: 'dark',
      showTour: true,
      version: CURRENT_VERSION,
    }
    document.documentElement.classList.add('dark')
    onComplete(state, false)
  }

  return (
    <div
      className={`min-h-dvh flex ${step === 0 ? 'items-center' : 'items-start sm:items-center'} justify-center px-5 py-10`}
    >
      <div className="w-full max-w-md">
        {step === 0 && (
          <div className="text-center space-y-8">
            <div className="space-y-3">
              <h1 className="font-semibold text-[2rem] leading-tight tracking-tight">
                Schedule Planner
              </h1>
              <p className="text-gray-500 dark:text-gray-400 text-base leading-relaxed text-balance">
                <span className="block">Can I take Friday off, and still go on my trip?</span>
                <span className="block">Yes or no, from your own hours.</span>
              </p>
            </div>

            <div className="space-y-3">
              <button
                onClick={() => setStep(1)}
                className="w-full flex items-center justify-center gap-2 px-6 py-3 bg-blue-600 hover:bg-blue-500 text-white rounded-xl min-h-13 text-base font-semibold transition-colors duration-150"
              >
                Use my own numbers
              </button>
              <button
                onClick={handleDemo}
                className="w-full flex items-center justify-center gap-2 px-6 py-3 text-gray-300 hover:text-white hover:bg-gray-800/60 rounded-xl min-h-13 text-base font-semibold border border-gray-700 transition-colors duration-150"
              >
                Look around with a demo
              </button>
              {onRestore && (
                <button
                  onClick={() => {
                    setRestoreError('')
                    setStep(RESTORE_STEP)
                  }}
                  className="w-full flex items-center justify-center gap-2 px-6 py-3 text-gray-400 hover:text-white rounded-xl min-h-11 text-base font-medium transition-colors duration-150"
                >
                  Restore from a backup
                </button>
              )}
              {link?.able && (
                <button
                  onClick={() => link.setJoining('ask')}
                  className="w-full px-2 py-3 text-gray-400 hover:text-white rounded-xl min-h-11 text-base font-medium transition-colors duration-150"
                >
                  I have a code from another device
                </button>
              )}
            </div>

            <p className="text-[13px] text-gray-500 text-balance">
              {link
                ? 'No account. Your plan stays in this browser unless you link a device.'
                : 'No account. Everything stays in this browser.'}
            </p>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-6">
            <div>
              <h2 className="font-semibold text-2xl">Your info</h2>
              <p className="text-sm text-gray-400 mt-1">Your last pay slip has most of this.</p>
            </div>

            <div className="space-y-4">
              <div>
                <label
                  htmlFor="setup-name"
                  className="block text-sm font-medium text-gray-300 mb-1"
                >
                  Name <span className="text-gray-500">(optional)</span>
                </label>
                <input
                  type="text"
                  id="setup-name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Your name"
                  className="w-full px-3 py-2 min-h-12 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl text-gray-900 dark:text-gray-100 text-base placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
              </div>

              <div>
                <label
                  htmlFor="setup-hire"
                  className="block text-sm font-medium text-gray-300 mb-1"
                >
                  First work day <span className="text-red-400">*</span>
                </label>
                <input
                  type="date"
                  id="setup-hire"
                  value={hireDate}
                  onChange={(e) => setHireDate(e.target.value)}
                  max={format(new Date(), 'yyyy-MM-dd')}
                  className="w-full px-3 py-2 min-h-12 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl text-gray-900 dark:text-gray-100 text-base focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
                {errors.hireDate && <p className="text-red-400 text-sm mt-1">{errors.hireDate}</p>}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label
                    htmlFor="setup-vacation"
                    className="block text-sm font-medium text-gray-300 mb-1"
                  >
                    Vacation hours <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    id="setup-vacation"
                    value={vacationHours}
                    onChange={(e) => setVacationHours(e.target.value)}
                    placeholder="47.30"
                    title="Your current vacation hour balance"
                    className="w-full px-3 py-2 min-h-12 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl text-gray-900 dark:text-gray-100 text-base placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  />
                  {errors.vacationHours && (
                    <p className="text-red-400 text-sm mt-1">{errors.vacationHours}</p>
                  )}
                </div>
                <div>
                  <label
                    htmlFor="setup-sick"
                    className="block text-sm font-medium text-gray-300 mb-1"
                  >
                    Sick hours
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    id="setup-sick"
                    value={sickHours}
                    onChange={(e) => setSickHours(e.target.value)}
                    placeholder="40"
                    title="Your current sick hour balance"
                    className="w-full px-3 py-2 min-h-12 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl text-gray-900 dark:text-gray-100 text-base placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  />
                  {errors.sickHours && (
                    <p className="text-red-400 text-sm mt-1">{errors.sickHours}</p>
                  )}
                  {!errors.sickHours && Number(sickHours) > defaultPolicy.sickLeaveMaxBalance && (
                    <p className="text-amber-400 text-[13px] mt-1">
                      Above the default {defaultPolicy.sickLeaveMaxBalance}-hr cap. Your balance is
                      kept; set your real cap in Settings → Policy.
                    </p>
                  )}
                </div>
                <div>
                  <label
                    htmlFor="setup-bank"
                    className="block text-sm font-medium text-gray-300 mb-1"
                  >
                    Bank hours
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    id="setup-bank"
                    value={bankHours}
                    onChange={(e) => setBankHours(e.target.value)}
                    placeholder="0"
                    title="Extra hours worked that can be used as time off. Leave it blank if you have none"
                    className="w-full px-3 py-2 min-h-12 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl text-gray-900 dark:text-gray-100 text-base placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  />
                  {errors.bankHours && (
                    <p className="text-red-400 text-sm mt-1">{errors.bankHours}</p>
                  )}
                </div>
              </div>
              <p className="text-[13px] text-gray-500 -mt-2">
                Leave sick and bank empty if you don’t have them.
              </p>

              <div>
                <label
                  htmlFor="setup-payday"
                  className="block text-sm font-medium text-gray-300 mb-1"
                >
                  Last payday <span className="text-red-400">*</span>
                </label>
                <input
                  type="date"
                  id="setup-payday"
                  value={lastPayday}
                  onChange={(e) => setLastPayday(e.target.value)}
                  max={format(new Date(), 'yyyy-MM-dd')}
                  className="w-full px-3 py-2 min-h-12 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl text-gray-900 dark:text-gray-100 text-base focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
                {errors.lastPayday && (
                  <p className="text-red-400 text-sm mt-1">{errors.lastPayday}</p>
                )}
              </div>
            </div>

            <div className="flex gap-3">
              <button
                onClick={() => setStep(0)}
                className="flex items-center gap-1 px-4 py-2 text-gray-400 hover:text-gray-200 transition-colors duration-150"
              >
                <ArrowLeft className="w-4 h-4" />
                Back
              </button>
              <button
                onClick={() => {
                  if (validateStep2()) setStep(2)
                }}
                className="flex-1 flex items-center justify-center gap-2 px-6 py-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl min-h-13 text-base font-semibold transition-colors duration-150"
              >
                Continue
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-6 text-center">
            <div className="space-y-3">
              <h2 className="font-semibold text-2xl">You’re all set</h2>
              <p className="text-gray-400 leading-relaxed">
                How fast you earn hours, your holidays and your limits are in Settings, whenever you
                want to check them.
              </p>
            </div>

            <button
              onClick={handleFinish}
              className="w-full flex items-center justify-center gap-2 px-6 py-3 bg-blue-600 hover:bg-blue-500 text-white rounded-xl min-h-13 text-base font-semibold transition-colors duration-150"
            >
              Open Schedule Planner
              <ArrowRight className="w-4 h-4" />
            </button>

            <button
              onClick={() => setStep(1)}
              className="text-sm text-gray-500 hover:text-gray-300 transition-colors duration-150"
            >
              Go back
            </button>
          </div>
        )}

        {step === RESTORE_STEP && (
          <div className="space-y-6">
            <div>
              <h2 className="font-semibold text-2xl">Restore from a backup</h2>
              <p className="text-sm text-gray-400 mt-1">
                Choose the file you downloaded in Settings, or that you mailed to yourself.
                Everything comes back as you left it, and paydays since then are added.
              </p>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragging(false)
                restoreFromFile(e.dataTransfer.files?.[0])
              }}
              className={`rounded-xl sm:border-2 border-dashed sm:p-6 text-center space-y-3 transition-colors duration-150 ${
                dragging ? 'border-blue-500 bg-blue-500/10' : 'border-gray-700 bg-gray-900/60'
              }`}
            >
              <button
                onClick={() => fileInputRef.current?.click()}
                className="w-full flex items-center justify-center gap-2 px-6 py-3 bg-blue-600 hover:bg-blue-500 text-white rounded-xl min-h-13 text-base font-semibold transition-colors duration-150"
              >
                <Upload className="w-4 h-4" />
                Choose backup file
              </button>
              <p className="max-sm:hidden text-[13px] text-gray-500">or drag and drop it here</p>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                aria-label="Backup file"
                onChange={(e) => {
                  restoreFromFile(e.target.files?.[0])
                  e.target.value = ''
                }}
                className="hidden"
              />
            </div>

            <details className="rounded-xl border border-gray-800 bg-gray-900/40 p-3">
              <summary className="cursor-pointer text-sm text-gray-300 flex items-center gap-2">
                <ClipboardPaste className="w-4 h-4" />
                Paste backup text instead
              </summary>
              <div className="mt-3 space-y-2.5">
                <p className="text-[13px] text-gray-500">
                  Emailed yourself the backup? Open it, copy everything, and paste it below.
                </p>
                <textarea
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  rows={5}
                  aria-label="Backup text"
                  placeholder="Paste your backup here"
                  spellCheck={false}
                  className="w-full px-3 py-2 text-[13px] font-mono bg-gray-950 border border-gray-700 rounded-lg text-gray-100 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-y"
                />
                <button
                  onClick={() => restoreFromText(pasteText)}
                  disabled={!pasteText.trim()}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium bg-gray-800 hover:bg-gray-700 text-gray-100 rounded-lg border border-gray-700 transition-colors duration-150 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Restore pasted backup
                </button>
              </div>
            </details>

            {restoreError && (
              <p role="alert" className="text-red-400 text-sm">
                {restoreError}
              </p>
            )}

            <button
              onClick={() => {
                setRestoreError('')
                setStep(0)
              }}
              className="flex items-center gap-1 px-4 py-2 text-gray-400 hover:text-gray-200 transition-colors duration-150"
            >
              <ArrowLeft className="w-4 h-4" />
              Back
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
