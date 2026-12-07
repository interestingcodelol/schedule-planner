import { getNowInZone } from '../lib/timeUtils'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  addDays,
  addMonths,
  addYears,
  differenceInCalendarDays,
  differenceInDays,
  differenceInYears,
  endOfYear,
  format,
  isBefore,
  parseISO,
  startOfDay,
  startOfYear,
} from 'date-fns'
import { Lightbulb } from 'lucide-react'
import { useAppState } from '../context'
import {
  projectBalance,
  getEffectiveCurrentBalances,
  computeAccrualTier,
  countWorkDays,
  getCarryoverOutlook,
  getSickOutlook,
  getNextBankPayout,
} from '../lib/projection'
import { computeHolidayDates } from '../lib/holidays'

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

type Insight = {
  text: string
  type: 'positive' | 'warning' | 'info'
}

export function Insights() {
  const { state } = useAppState()

  const insights = useMemo(() => {
    const today = startOfDay(
      parseISO(getNowInZone(state.profile.timezone || 'America/New_York').isoDate),
    )
    const effective = getEffectiveCurrentBalances(state)
    const yearEnd = endOfYear(today)
    const hireDate = parseISO(state.profile.hireDate)
    const yos = differenceInYears(today, hireDate)
    const tier = computeAccrualTier(state.policy, yos)
    const periodsPerYear = Math.round(365 / state.policy.payPeriodLengthDays)
    const annualAccrual = tier.hoursPerPayPeriod * periodsPerYear
    const hoursPerDay = state.policy.hoursPerWorkDay

    const yearEndProj = projectBalance(state, yearEnd)

    const futureVacations = state.plannedVacations.filter(
      (v) => v.kind !== 'logged_past' && !isBefore(parseISO(v.endDate), today),
    )

    // Buffer = hours left over AFTER all planned time off is funded, derived
    // from the projection so this agrees with StatusCards / VacationPlanner
    // (which use projectBalance). The projection already honors hourSource and
    // actualHoursUsed when deducting, and surfaces any uncovered hours as
    // `shortfall`. Guard against absent projection fields so we never crash.
    const projectedRemaining = Number.isFinite(yearEndProj?.totalAvailable)
      ? yearEndProj.totalAvailable
      : 0
    const projectedShortfall = Number.isFinite(yearEndProj?.shortfall) ? yearEndProj.shortfall : 0
    const sickDaysBuffer = Math.floor(Math.max(0, projectedRemaining) / hoursPerDay)

    // Tier-aware carry-over picture for the next payout (correct cap + exact
    // payout even across a service anniversary), shared with StatusCards/forecast.
    const carryover = getCarryoverOutlook(state)
    const sickOutlook = getSickOutlook(state)

    const pool: Array<Insight | null> = []

    if (carryover.cap !== null && carryover.projectedPayout > 0) {
      pool.push({
        text: `Projected to exceed the ${Math.round(carryover.cap)}h carry-over cap by **${fmt(carryover.projectedPayout)} hrs** — excess is paid out ${carryover.payoutDate ? `on ${format(carryover.payoutDate, 'MMM d, yyyy')}` : 'on the first pay date after the carry-over date'}`,
        type: 'warning',
      })
    }

    if (sickOutlook.projectedForfeit > 0) {
      pool.push({
        text: `Projected to forfeit **${fmt(sickOutlook.projectedForfeit)} hrs** of sick leave on ${format(sickOutlook.forfeitDate, 'MMM d, yyyy')} — over the ${Math.round(sickOutlook.carryoverCap ?? 0)}h carry-over limit; sick time isn't paid out`,
        type: 'warning',
      })
    }

    if ((sickDaysBuffer < 1 || projectedShortfall > 0) && futureVacations.length > 0) {
      pool.push({
        text:
          projectedShortfall > 0
            ? `Your planned time off exceeds your projected hours by **${fmt(projectedShortfall)} hrs** — you'll be short`
            : `Your planned time off accounts for **nearly all** of your available hours`,
        type: 'warning',
      })
    }

    // Tier transition coming up within 6 months
    pool.push(
      (() => {
        const tiers = state.policy.accrualTiers
        const idx = tiers.findIndex(
          (t) => yos >= t.minYears && (t.maxYears === null || yos < t.maxYears),
        )
        if (idx < 0 || idx >= tiers.length - 1) return null
        const nextTier = tiers
          .slice(idx + 1)
          .find((t) => t.hoursPerPayPeriod > tier.hoursPerPayPeriod)
        if (!nextTier) return null
        // Match projection's completed-service-year convention. addYears clamps
        // Feb 29 to Feb 28, but differenceInYears advances on Mar 1 in a
        // non-leap year, so move to that actual transition date when needed.
        let transitionDate = addYears(hireDate, Math.ceil(nextTier.minYears))
        if (differenceInYears(transitionDate, hireDate) < nextTier.minYears) {
          transitionDate = addDays(transitionDate, 1)
        }
        const daysToNext = differenceInCalendarDays(transitionDate, today)
        if (daysToNext <= 0 || transitionDate > addMonths(today, 6)) return null
        return {
          text: `Accrual rate increases to **${fmt(nextTier.hoursPerPayPeriod)} hrs/period** in ${daysToNext} day${daysToNext !== 1 ? 's' : ''} (work anniversary)`,
          type: 'positive',
        }
      })(),
    )

    if (carryover.cap !== null) {
      const surplus = yearEndProj.vacationBalance - carryover.cap
      if (surplus > -20 && surplus <= 0) {
        pool.push({
          text: `Projected year-end vacation is **${fmt(yearEndProj.vacationBalance)} hrs**, under the ${Math.round(carryover.cap)}h carry-over cap`,
          type: 'positive',
        })
      }
    }

    if (!state.policy.hideBankHours) {
      const bankPayout = getNextBankPayout(state)
      if (bankPayout.payoutDate && bankPayout.projectedPayout > 0) {
        pool.push({
          text: `**${fmt(bankPayout.projectedPayout)} bank hrs** projected to be paid out on ${format(bankPayout.payoutDate, 'MMM d')}`,
          type: 'info',
        })
      } else if (effective.bank > 0) {
        pool.push({ text: `**${fmt(effective.bank)} bank hrs** in your account`, type: 'info' })
      }
    }

    // New-year preview (Nov/Dec): what carries into January and where sick
    // leave lands after the Jan 1 reset, so nobody is surprised by the rollover.
    if (today.getMonth() >= 10) {
      const nextYear = today.getFullYear() + 1
      const jan1Proj = projectBalance(state, new Date(nextYear, 0, 1))
      const sickAfterReset = jan1Proj.sickBalance
      const vacationIntoJan = yearEndProj.vacationBalance
      const keptNote =
        carryover.cap !== null && carryover.projectedPayout > 0 && carryover.payoutDate
          ? ` (anything over the ${Math.round(carryover.cap)}h cap and unused by ${format(carryover.payoutDate, 'MMM d')} is paid out)`
          : ''
      pool.push({
        text: `Into ${nextYear}: **${fmt(vacationIntoJan)} vacation hrs** carry over${keptNote}, and sick leave resets to **${fmt(sickAfterReset)} hrs** on Jan 1`,
        type: 'info',
      })
    }

    pool.push(
      (() => {
        const yStart = startOfYear(today)
        const yEnd = endOfYear(today)
        const totalDays = Math.max(1, differenceInDays(yEnd, yStart))
        const daysIn = differenceInDays(today, yStart)
        const yearPct = Math.round((daysIn / totalDays) * 100)
        const periodsSoFar = Math.max(
          0,
          Math.floor(differenceInDays(today, yStart) / state.policy.payPeriodLengthDays),
        )
        const ytdAccrual = periodsSoFar * tier.hoursPerPayPeriod
        if (yearPct < 5 || ytdAccrual < 1) return null
        return {
          text: `${yearPct}% through the year — you've accrued **~${fmt(ytdAccrual)} vacation hrs** so far`,
          type: 'info',
        }
      })(),
    )

    pool.push(
      (() => {
        const lookahead = addDays(today, 90)
        const all = [
          ...computeHolidayDates(state.policy, today.getFullYear()),
          ...computeHolidayDates(state.policy, today.getFullYear() + 1),
        ]
        const upcoming = all.filter((d) => d > today && d <= lookahead).length
        if (upcoming === 0) return null
        return {
          text: `**${upcoming} paid holiday${upcoming !== 1 ? 's' : ''}** on the calendar in the next 90 days`,
          type: 'positive',
        }
      })(),
    )

    const monthlyAccrual = (tier.hoursPerPayPeriod * 30) / state.policy.payPeriodLengthDays
    pool.push({
      text: `You earn **~${fmt(monthlyAccrual)} hrs/month** — that's about ${fmt(monthlyAccrual / hoursPerDay)} days of time off per month`,
      type: 'info',
    })

    // PTO + holidays as a ratio of total time off in the year. Holidays are
    // "free" days off; PTO scheduled by the user costs hours. Ratio gives a
    // sense of how much of their year-end time-off mix comes from each.
    pool.push(
      (() => {
        const yearStart = startOfYear(today)
        const yearEnd2 = endOfYear(today)
        const holidayCount = computeHolidayDates(state.policy, today.getFullYear()).filter(
          (d) =>
            d >= yearStart && d <= yearEnd2 && state.policy.workDaysPerWeek.includes(d.getDay()),
        ).length
        const plannedDays = state.plannedVacations
          .filter((v) => v.kind !== 'logged_past')
          .filter((v) => parseISO(v.startDate) >= yearStart && parseISO(v.endDate) <= yearEnd2)
          .reduce((sum, v) => {
            const s = parseISO(v.startDate)
            const e = parseISO(v.endDate)
            return sum + countWorkDays(s, e, state.policy)
          }, 0)
        const totalOff = holidayCount + plannedDays
        if (totalOff < 1) return null
        const holidayPct = Math.round((holidayCount / totalOff) * 100)
        const ptoPct = 100 - holidayPct
        return {
          text: `**${holidayPct}%** of your year-off days come from holidays · **${ptoPct}%** from your own PTO (${holidayCount} holidays + ${plannedDays} planned)`,
          type: 'info',
        }
      })(),
    )

    // YTD utilization: how much of your annual PTO accrual you've already
    // committed to (used + scheduled-future). Pairs with the YTD-accrual
    // tip already in the pool — accrued vs spent gives both halves.
    pool.push(
      (() => {
        const yearStart = startOfYear(today)
        const yearEnd2 = endOfYear(today)
        const totalDays = Math.max(1, differenceInDays(yearEnd2, yearStart))
        const yearPct = Math.round((differenceInDays(today, yearStart) / totalDays) * 100)
        const usedAndScheduledHrs = state.plannedVacations
          .filter((v) => parseISO(v.startDate) >= yearStart && parseISO(v.endDate) <= yearEnd2)
          .reduce((sum, v) => {
            const s = parseISO(v.startDate)
            const e = parseISO(v.endDate)
            const wd = countWorkDays(s, e, state.policy)
            // Actual hours are the total for the entry, not a daily rate.
            return sum + (v.actualHoursUsed ?? wd * (v.hoursPerDay ?? hoursPerDay))
          }, 0)
        if (annualAccrual < 1) return null
        const utilPct = Math.round((usedAndScheduledHrs / annualAccrual) * 100)
        if (utilPct < 1) return null
        return {
          text: `You've used **${utilPct}%** of your annual PTO (${fmt(usedAndScheduledHrs)} of ${fmt(annualAccrual)} hrs) — year is ${yearPct}% done`,
          type: 'info',
        }
      })(),
    )

    return pool.filter((x): x is Insight => x !== null).slice(0, 4)
  }, [state])

  // On wide screens the tips sit on one row that scrolls sideways with no
  // scrollbar. Fading whichever edge has more tips beyond it shows that the
  // row continues, instead of a tip simply ending mid-word at the card edge.
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ before: false, after: false })
  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const update = () => {
      const before = el.scrollLeft > 1
      const after = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
      setEdges((prev) =>
        prev.before === before && prev.after === after ? prev : { before, after },
      )
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      observer?.disconnect()
    }
  }, [insights])

  if (insights.length === 0) return null

  // Three on-brand semantic colors only: informational tips use the app's
  // blue/cyan brand hue (not washed-out gray), positive milestones stay
  // emerald, and warnings stay amber. Keeps the row colorful but restrained.
  const colorMap = {
    positive: 'text-emerald-600 dark:text-emerald-400',
    warning: 'text-amber-600 dark:text-amber-400',
    info: 'text-sky-700 dark:text-sky-300',
  }

  const dotMap = {
    positive: 'bg-emerald-500',
    warning: 'bg-amber-500',
    info: 'bg-sky-500',
  }

  return (
    <section
      aria-label="Planning insights"
      className="glass-card rounded-xl px-3 py-1.5 sm:px-4 flex items-center gap-2 sm:gap-3"
    >
      <Lightbulb className="w-4 h-4 text-amber-500 shrink-0" />
      {/* Responsive, scrollbar-free at every width:
       *  - Mobile/tablet: wraps into a tidy multi-line block (no horizontal
       *    scroll, so no scrollbar) — text wraps so nothing overflows.
       *  - lg+: a single row; if the tips don't all fit they scroll
       *    horizontally with the scrollbar hidden (never grows to two rows). */}
      <div
        ref={scrollerRef}
        tabIndex={0}
        aria-label="Planning insight messages"
        data-more-before={edges.before || undefined}
        data-more-after={edges.after || undefined}
        className="scroll-fade-x flex flex-wrap lg:flex-nowrap items-start lg:items-center gap-x-4 sm:gap-x-6 gap-y-1.5 lg:overflow-x-auto no-scrollbar flex-1 min-w-0"
      >
        {insights.map((insight, i) => (
          <div
            key={i}
            className="flex items-start lg:items-center gap-1.5 min-w-0 max-w-full lg:max-w-none lg:shrink-0 whitespace-normal lg:whitespace-nowrap"
          >
            <span
              className={`w-1.5 h-1.5 sm:w-2 sm:h-2 mt-1 lg:mt-0 rounded-full shrink-0 ${dotMap[insight.type]}`}
            />
            {/* Base text is a calm muted gray; only the key value(s) wrapped in
             *  **…** get the semantic accent color, so each tip highlights what
             *  matters without flooding the row with color. */}
            <span className="text-xs leading-snug text-gray-500 dark:text-gray-400">
              {insight.text.split('**').map((seg, j) =>
                j % 2 === 1 ? (
                  <span key={j} className={`font-semibold ${colorMap[insight.type]}`}>
                    {seg}
                  </span>
                ) : (
                  seg
                ),
              )}
            </span>
          </div>
        ))}
      </div>
    </section>
  )
}
