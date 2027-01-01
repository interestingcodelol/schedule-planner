import { useState } from 'react'
import { Plus, Trash2, ChevronDown, ChevronRight } from 'lucide-react'
import type { AccrualTier, PolicyConfig } from '../lib/types'
import { formatHolidayRule } from '../lib/holidays'
import { NumberInput } from './NumberInput'

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
function clampDayForMonth(day: number, month: number): number {
  const max = DAYS_IN_MONTH[month - 1] ?? 31
  if (!Number.isFinite(day) || day < 1) return 1
  return Math.min(Math.floor(day), max)
}
function clampPositive(n: number, fallback: number): number {
  if (!Number.isFinite(n) || n <= 0) return fallback
  return n
}
function clampNonNegativeInt(n: number, fallback: number): number {
  if (!Number.isFinite(n) || n < 0) return fallback
  return Math.floor(n)
}

type Props = {
  policy: PolicyConfig
  onChange: (policy: PolicyConfig) => void
}

/** What a step is called elsewhere: "Years 2 to 5" are the second to the
 *  fifth. A name someone made up themselves stays. */
const named = (t: AccrualTier): AccrualTier =>
  t.label && !/year/i.test(t.label)
    ? t
    : {
        ...t,
        label:
          t.maxYears === null
            ? `Years ${t.minYears + 1}+`
            : t.maxYears - t.minYears === 1
              ? `Year ${t.maxYears}`
              : `Years ${t.minYears + 1}–${t.maxYears}`,
      }

const number =
  'h-11 min-w-0 bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 text-base border border-gray-200 dark:border-gray-700/60 rounded-xl text-center focus:outline-none focus:ring-1 focus:ring-blue-500'

const daysIn = (month: number) => new Date(2024, month, 0).getDate()

export function PolicyEditor({ policy, onChange }: Props) {
  const [showHolidays, setShowHolidays] = useState(false)
  const [editing, setEditing] = useState<number | null>(null)

  const steps = policy.accrualTiers
  const saveSteps = (accrualTiers: AccrualTier[]) =>
    onChange({ ...policy, accrualTiers: accrualTiers.map(named) })
  const changeRate = (i: number, hours: number) =>
    saveSteps(steps.map((t, at) => (at === i ? { ...t, hoursPerPayPeriod: hours } : t)))
  /** A step starts where the one before it ends, so one number moves both.
   *  Half-typed years that would jump over a neighbour are left alone. */
  const changeStart = (i: number, years: number) => {
    const from = clampNonNegativeInt(years, steps[i].minYears),
      end = steps[i].maxYears
    if (from <= steps[i - 1].minYears || (end !== null && from >= end)) return
    saveSteps(
      steps.map((t, at) =>
        at === i ? { ...t, minYears: from } : at === i - 1 ? { ...t, maxYears: from } : t,
      ),
    )
  }
  const addStep = () => {
    const last = steps[steps.length - 1]
    const from = last.maxYears ?? last.minYears + 5
    saveSteps([
      ...steps.slice(0, -1),
      { ...last, maxYears: from },
      { minYears: from, maxYears: null, hoursPerPayPeriod: last.hoursPerPayPeriod, label: '' },
    ])
  }
  /** The step before takes over its years. The first one's go to the next. */
  const removeStep = (i: number) => {
    if (steps.length <= 1) return
    const gone = steps[i]
    saveSteps(
      steps.flatMap((t, at) =>
        at === i
          ? []
          : i > 0 && at === i - 1
            ? [{ ...t, maxYears: gone.maxYears }]
            : i === 0 && at === 1
              ? [{ ...t, minYears: gone.minYears }]
              : [t],
      ),
    )
  }

  const addHoliday = () => {
    setEditing(policy.holidays.length)
    onChange({
      ...policy,
      holidays: [
        ...policy.holidays,
        {
          type: 'fixed',
          month: 1,
          day: 1,
          name: 'New holiday',
          weekendObservance: 'nearest_weekday',
        },
      ],
    })
  }

  const changeHoliday = (index: number, rule: (typeof policy.holidays)[number]) =>
    onChange({ ...policy, holidays: policy.holidays.map((h, i) => (i === index ? rule : h)) })

  const removeHoliday = (index: number) => {
    setEditing(null)
    onChange({
      ...policy,
      holidays: policy.holidays.filter((_, i) => i !== index),
    })
  }

  return (
    <div className="space-y-6">
      {/* Accrual Tiers */}
      <div>
        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-3">
          How fast you earn vacation
        </h3>
        <p className="text-[13px] text-gray-500 dark:text-gray-400 mb-3">
          The hours each paycheck adds, by your years at work.
        </p>
        <div className="border-y border-gray-200 dark:border-gray-700/60 divide-y divide-gray-200 dark:divide-gray-700/60">
          {steps.map((t, i) => (
            <div key={i} className="min-h-15 flex items-center justify-between gap-2 text-sm">
              {i === 0 ? (
                <span>From the start</span>
              ) : (
                <label className="flex items-center gap-1.5 min-[360px]:gap-2 whitespace-nowrap">
                  After
                  <NumberInput
                    min="1"
                    step="1"
                    value={t.minYears}
                    onValue={(n) => changeStart(i, n)}
                    aria-label={`Years before step ${i + 1}`}
                    className={`${number} w-11 min-[360px]:w-12`}
                  />
                  {t.minYears === 1 ? 'year' : 'years'}
                </label>
              )}
              <span className="flex items-center gap-1.5 min-[360px]:gap-2 text-gray-500 dark:text-gray-400">
                <NumberInput
                  min="0.01"
                  step="0.01"
                  value={t.hoursPerPayPeriod}
                  onValue={(n) => changeRate(i, clampPositive(n, t.hoursPerPayPeriod || 0.01))}
                  aria-label={`Hours each paycheck, step ${i + 1}`}
                  className={`${number} w-18 min-[360px]:w-20`}
                />
                <span className="hidden min-[360px]:inline">hours</span>
                {steps.length > 1 && (
                  <button
                    onClick={() => removeStep(i)}
                    className="w-9 h-11 -mr-2 shrink-0 flex items-center justify-center text-gray-500 dark:text-gray-400 rounded-xl"
                    aria-label={`Remove step ${i + 1}`}
                  >
                    <Trash2 size={18} />
                  </button>
                )}
              </span>
            </div>
          ))}
        </div>
        <button
          onClick={addStep}
          className="min-h-11 flex items-center gap-1.5 text-sm font-medium text-blue-600 dark:text-blue-400"
        >
          <Plus size={18} /> Add a step
        </button>
      </div>

      {/* Pay Period & Work Schedule */}
      <div>
        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-3">
          Your work week
        </h3>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[13px] text-gray-500 dark:text-gray-400 mb-1">
              Days between pay
            </label>
            <NumberInput
              min="1"
              max="31"
              value={policy.payPeriodLengthDays}
              onValue={(n) => {
                const raw = n
                onChange({
                  ...policy,
                  payPeriodLengthDays: clampNonNegativeInt(raw, policy.payPeriodLengthDays) || 1,
                })
              }}
              className="w-full px-3 min-h-11 text-base bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>
          <div>
            <label className="block text-[13px] text-gray-500 dark:text-gray-400 mb-1">
              Hours in a work day
            </label>
            <NumberInput
              min="0.5"
              max="24"
              step="0.5"
              value={policy.hoursPerWorkDay}
              onValue={(n) =>
                onChange({
                  ...policy,
                  // The loader rejects more than 24, so never save it.
                  hoursPerWorkDay: Math.min(24, clampPositive(n, policy.hoursPerWorkDay)),
                })
              }
              className="w-full px-3 min-h-11 text-base bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>
        </div>
        <div className="mt-3">
          <label className="block text-[13px] text-gray-500 dark:text-gray-400 mb-1">
            Work days
          </label>
          <div className="grid grid-cols-7 gap-1">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day, i) => (
              <button
                key={day}
                onClick={() => {
                  const workDays = policy.workDaysPerWeek.includes(i)
                    ? policy.workDaysPerWeek.filter((d) => d !== i)
                    : [...policy.workDaysPerWeek, i].sort()
                  onChange({ ...policy, workDaysPerWeek: workDays })
                }}
                className={`min-h-11 min-w-0 text-sm rounded-xl ${
                  policy.workDaysPerWeek.includes(i)
                    ? 'bg-blue-600 text-white'
                    : 'bg-gray-100 dark:bg-gray-800 text-gray-500'
                } transition-colors duration-150`}
                aria-label={`${day} ${policy.workDaysPerWeek.includes(i) ? 'enabled' : 'disabled'}`}
              >
                {day}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Carryover */}
      <div>
        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-3">
          What moves to the next year
        </h3>
        <p className="text-[13px] text-gray-500 dark:text-gray-400 mb-3">
          Vacation hours keep adding up. Once a year, what you have above the limit is paid out, on
          the first payday from the date below. For a date in January to April, hours you earned
          since January 1 don’t count yet.
        </p>
        <div className="space-y-3">
          <div>
            <label className="block text-[13px] text-gray-500 dark:text-gray-400 mb-1">
              The limit is
            </label>
            <select
              value={policy.carryoverCapStrategy}
              onChange={(e) =>
                onChange({
                  ...policy,
                  carryoverCapStrategy: e.target.value as PolicyConfig['carryoverCapStrategy'],
                })
              }
              className="w-full px-3 min-h-11 text-base bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500"
            >
              <option value="annual_accrual">What you earn in a year</option>
              <option value="fixed_hours">A number of hours</option>
              <option value="unlimited">No limit</option>
            </select>
          </div>
          {policy.carryoverCapStrategy === 'fixed_hours' && (
            <div>
              <label className="block text-[13px] text-gray-500 dark:text-gray-400 mb-1">
                The limit, in hours
              </label>
              <NumberInput
                min="0"
                step="1"
                value={policy.carryoverFixedCap ?? 0}
                onValue={(n) =>
                  onChange({
                    ...policy,
                    carryoverFixedCap: clampNonNegativeInt(n, policy.carryoverFixedCap ?? 0),
                  })
                }
                className="w-full px-3 min-h-11 text-base bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] text-gray-500 dark:text-gray-400 mb-1">
                Paid out in
              </label>
              <select
                value={policy.carryoverPayoutDate.month}
                onChange={(e) => {
                  const month = Number(e.target.value)
                  onChange({
                    ...policy,
                    carryoverPayoutDate: {
                      month,
                      day: clampDayForMonth(policy.carryoverPayoutDate.day, month),
                    },
                  })
                }}
                className="w-full px-3 min-h-11 text-base bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500"
              >
                {Array.from({ length: 12 }, (_, i) => (
                  <option key={i + 1} value={i + 1}>
                    {new Date(2000, i).toLocaleString('en', { month: 'long' })}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[13px] text-gray-500 dark:text-gray-400 mb-1">
                From day
              </label>
              <NumberInput
                min="1"
                max={DAYS_IN_MONTH[policy.carryoverPayoutDate.month - 1] ?? 31}
                value={policy.carryoverPayoutDate.day}
                onValue={(n) =>
                  onChange({
                    ...policy,
                    carryoverPayoutDate: {
                      ...policy.carryoverPayoutDate,
                      day: clampDayForMonth(n, policy.carryoverPayoutDate.month),
                    },
                  })
                }
                className="w-full px-3 min-h-11 text-base bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Sick Leave */}
      <div>
        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-3">Sick hours</h3>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[13px] text-gray-500 dark:text-gray-400 mb-1">
              New each year
            </label>
            <NumberInput
              min="0"
              step="1"
              value={policy.sickLeaveAnnualGrant}
              onValue={(n) =>
                onChange({
                  ...policy,
                  sickLeaveAnnualGrant: clampNonNegativeInt(n, policy.sickLeaveAnnualGrant),
                })
              }
              className="w-full px-3 min-h-11 text-base bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>
          <div>
            <label className="block text-[13px] text-gray-500 dark:text-gray-400 mb-1">
              Most you can have
            </label>
            <NumberInput
              min="0"
              step="1"
              value={policy.sickLeaveMaxBalance}
              onValue={(n) =>
                onChange({
                  ...policy,
                  sickLeaveMaxBalance: clampNonNegativeInt(n, policy.sickLeaveMaxBalance),
                })
              }
              className="w-full px-3 min-h-11 text-base bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>
        </div>
        <div className="mt-3">
          <label className="block text-[13px] text-gray-500 dark:text-gray-400 mb-1">
            Most that moves to the next year
          </label>
          <NumberInput
            min="0"
            step="1"
            value={policy.sickLeaveCarryoverCap ?? 40}
            onValue={(n) =>
              onChange({
                ...policy,
                sickLeaveCarryoverCap: clampNonNegativeInt(n, policy.sickLeaveCarryoverCap ?? 40),
              })
            }
            className="w-full px-3 min-h-11 text-base bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
          <p className="text-[13px] text-gray-500 dark:text-gray-400 mt-1">
            What you have above it ends on January 1. Sick hours are never paid out. If none of
            yours end, make it the same as the most you can have.
          </p>
        </div>
      </div>

      {/* Bank Hours */}
      <div>
        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-3">Bank hours</h3>
        <label className="flex items-center gap-2 mb-3 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={!policy.hideBankHours}
            onChange={(e) => onChange({ ...policy, hideBankHours: !e.target.checked })}
            className="w-4 h-4 rounded accent-blue-600"
          />
          <span className="text-[13px] text-gray-600 dark:text-gray-300">Show bank hours</span>
        </label>
        <p className="text-[13px] text-gray-500 dark:text-gray-400 mb-3">
          Extra hours you worked. If your job doesn’t have them, switch this off and they’re gone
          from every page.
        </p>
        {policy.hideBankHours ? null : (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] text-gray-500 dark:text-gray-400 mb-1">
                First date they’re paid out
              </label>
              <div className="flex gap-1">
                <select
                  value={policy.bankHoursPayoutStart.month}
                  onChange={(e) => {
                    const month = Number(e.target.value)
                    onChange({
                      ...policy,
                      bankHoursPayoutStart: {
                        month,
                        day: clampDayForMonth(policy.bankHoursPayoutStart.day, month),
                      },
                    })
                  }}
                  className="flex-1 px-3 min-h-11 text-base bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  {Array.from({ length: 12 }, (_, i) => (
                    <option key={i + 1} value={i + 1}>
                      {new Date(2000, i).toLocaleString('en', { month: 'short' })}
                    </option>
                  ))}
                </select>
                <NumberInput
                  min="1"
                  max={DAYS_IN_MONTH[policy.bankHoursPayoutStart.month - 1] ?? 31}
                  value={policy.bankHoursPayoutStart.day}
                  onValue={(n) =>
                    onChange({
                      ...policy,
                      bankHoursPayoutStart: {
                        ...policy.bankHoursPayoutStart,
                        day: clampDayForMonth(n, policy.bankHoursPayoutStart.month),
                      },
                    })
                  }
                  className="w-14 px-3 min-h-11 text-base bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 border border-gray-200 dark:border-gray-700/60 rounded-xl text-center focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>
            </div>
            <div>
              <label className="block text-[13px] text-gray-500 dark:text-gray-400 mb-1">
                Second date
              </label>
              <div className="flex gap-1">
                <select
                  value={policy.bankHoursPayoutEnd.month}
                  onChange={(e) => {
                    const month = Number(e.target.value)
                    onChange({
                      ...policy,
                      bankHoursPayoutEnd: {
                        month,
                        day: clampDayForMonth(policy.bankHoursPayoutEnd.day, month),
                      },
                    })
                  }}
                  className="flex-1 px-3 min-h-11 text-base bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  {Array.from({ length: 12 }, (_, i) => (
                    <option key={i + 1} value={i + 1}>
                      {new Date(2000, i).toLocaleString('en', { month: 'short' })}
                    </option>
                  ))}
                </select>
                <NumberInput
                  min="1"
                  max={DAYS_IN_MONTH[policy.bankHoursPayoutEnd.month - 1] ?? 31}
                  value={policy.bankHoursPayoutEnd.day}
                  onValue={(n) =>
                    onChange({
                      ...policy,
                      bankHoursPayoutEnd: {
                        ...policy.bankHoursPayoutEnd,
                        day: clampDayForMonth(n, policy.bankHoursPayoutEnd.month),
                      },
                    })
                  }
                  className="w-14 px-3 min-h-11 text-base bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 border border-gray-200 dark:border-gray-700/60 rounded-xl text-center focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>
            </div>
            <div className="col-span-2">
              <label className="block text-[13px] text-gray-500 dark:text-gray-400 mb-1">
                Paid out
              </label>
              <select
                aria-label="When bank hours are paid out"
                value={policy.bankHoursPayoutTiming ?? 'payday'}
                onChange={(e) =>
                  onChange({
                    ...policy,
                    bankHoursPayoutTiming: e.target.value as 'payday' | 'exact_date',
                  })
                }
                className="w-full px-3 min-h-11 text-base bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500"
              >
                <option value="exact_date">On the date itself</option>
                <option value="payday">On the first payday from then</option>
              </select>
            </div>
            <p className="col-span-2 text-[13px] text-gray-500 dark:text-gray-400 leading-snug">
              All of them are paid out on each date. Only once a year? Set both dates the same.
            </p>
          </div>
        )}
      </div>

      {/* Holidays */}
      <div>
        <button
          onClick={() => setShowHolidays(!showHolidays)}
          className="flex items-center gap-1.5 text-sm font-semibold text-gray-700 dark:text-gray-300"
        >
          {showHolidays ? (
            <ChevronDown className="w-4 h-4" />
          ) : (
            <ChevronRight className="w-4 h-4" />
          )}
          Holidays ({policy.holidays.length})
        </button>

        {showHolidays && (
          <div className="mt-3 space-y-2">
            {policy.holidays.map((rule, i) => (
              <div
                key={i}
                className="flex items-center gap-1 pl-3 border border-gray-200 dark:border-gray-700/60 rounded-xl text-sm"
              >
                {rule.type === 'fixed' && editing === i ? (
                  <span className="flex-1 min-w-0 py-2 flex flex-wrap items-center gap-2">
                    <input
                      value={rule.name}
                      onChange={(e) => changeHoliday(i, { ...rule, name: e.target.value })}
                      aria-label={`Holiday ${i + 1} name`}
                      className="flex-1 basis-40 min-w-0 h-11 px-3 bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 text-base border border-gray-200 dark:border-gray-700/60 rounded-xl"
                    />
                    <span className="flex gap-2">
                      <select
                        value={rule.month}
                        onChange={(e) =>
                          changeHoliday(i, {
                            ...rule,
                            month: Number(e.target.value),
                            day: Math.min(rule.day, daysIn(Number(e.target.value))),
                          })
                        }
                        aria-label={`${rule.name} month`}
                        className="h-11 px-2 bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 text-base border border-gray-200 dark:border-gray-700/60 rounded-xl"
                      >
                        {Array.from({ length: 12 }, (_, m) => (
                          <option key={m} value={m + 1}>
                            {new Date(2024, m, 1).toLocaleString('en', { month: 'short' })}
                          </option>
                        ))}
                      </select>
                      <NumberInput
                        min="1"
                        max={daysIn(rule.month)}
                        step="1"
                        value={rule.day}
                        onValue={(n) =>
                          changeHoliday(i, {
                            ...rule,
                            day: Math.min(
                              daysIn(rule.month),
                              Math.max(1, Math.round(n) || rule.day),
                            ),
                          })
                        }
                        aria-label={`${rule.name} day`}
                        className="w-14 h-11 bg-gray-50 dark:bg-gray-800/60 text-gray-900 dark:text-gray-100 text-base border border-gray-200 dark:border-gray-700/60 rounded-xl text-center"
                      />
                    </span>
                  </span>
                ) : (
                  <>
                    <span className="flex-1 min-w-0 py-2.5">{formatHolidayRule(rule)}</span>
                    {rule.type === 'fixed' && (
                      <button
                        onClick={() => setEditing(i)}
                        className="min-h-11 px-2 font-medium text-blue-600 dark:text-blue-400 rounded-xl"
                        aria-label={`Change ${rule.name}`}
                      >
                        Change
                      </button>
                    )}
                  </>
                )}
                <button
                  onClick={() => removeHoliday(i)}
                  className="w-11 h-11 shrink-0 flex items-center justify-center text-gray-500 dark:text-gray-400 rounded-xl"
                  aria-label={`Remove ${rule.name}`}
                >
                  <Trash2 size={18} />
                </button>
              </div>
            ))}
            <button
              onClick={addHoliday}
              className="min-h-11 flex items-center gap-1.5 text-sm font-medium text-blue-600 dark:text-blue-400"
            >
              <Plus size={18} /> Add a holiday
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
