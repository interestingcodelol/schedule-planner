import {
  format,
  addDays,
  addWeeks,
  nextMonday,
  nextFriday,
  startOfWeek,
  startOfMonth,
  endOfMonth,
  isValid,
  parseISO,
  endOfYear,
  getDay,
  differenceInYears,
  differenceInDays,
  isBefore,
  subDays,
} from 'date-fns'
import { previewAddition } from './plannedMerge'
import type { AppState, PlannedVacation } from './types'
import {
  analyzeTripImpact,
  computeAccrualTier,
  countWorkDays,
  earliestAffordableTripStart,
  getSickOutlook,
  getEffectiveCurrentBalances,
  getCarryoverOutlook,
  projectBalance,
} from './projection'
import { getNowInZone } from './timeUtils'

export type ChatResponse = {
  text: string
  action?: {
    type: 'plan_vacation'
    startDate: string
    endDate: string
    note?: string
    /** Pool to draw from; unset means Auto. */
    hourSource?: PlannedVacation['hourSource']
    /** Partial day ("half day", "4 hours"); unset means a full work day. */
    hoursPerDay?: number
  }
}

const MONTH_MAP: Record<string, number> = {
  january: 0,
  jan: 0,
  february: 1,
  feb: 1,
  march: 2,
  mar: 2,
  april: 3,
  apr: 3,
  may: 4,
  june: 5,
  jun: 5,
  july: 6,
  jul: 6,
  august: 7,
  aug: 7,
  september: 8,
  sep: 8,
  sept: 8,
  october: 9,
  oct: 9,
  november: 10,
  nov: 10,
  december: 11,
  dec: 11,
}

const ORDINAL_MAP: Record<string, number> = {
  first: 1,
  '1st': 1,
  second: 2,
  '2nd': 2,
  third: 3,
  '3rd': 3,
  fourth: 4,
  '4th': 4,
  fifth: 5,
  '5th': 5,
  last: -1,
}

const DAY_MAP: Record<string, number> = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  thur: 4,
  thurs: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

function findMonthInText(text: string): number | null {
  for (const [name, idx] of Object.entries(MONTH_MAP)) {
    if (text.includes(name)) return idx
  }
  return null
}

// Get the Nth week (Mon-Fri) of a given month
function getNthWeekOfMonth(month: number, n: number, year: number): { start: Date; end: Date } {
  const monthStart = startOfMonth(new Date(year, month, 1))
  const monthEnd = endOfMonth(monthStart)

  if (n === -1) {
    // "last week" — find the last Monday in the month
    let d = monthEnd
    while (getDay(d) !== 1) d = subDays(d, 1)
    const fri = addDays(d, 4)
    return { start: d, end: isBefore(fri, monthEnd) ? fri : monthEnd }
  }

  // Find the first Monday of the month
  let firstMon = monthStart
  while (getDay(firstMon) !== 1) firstMon = addDays(firstMon, 1)

  const weekStart = addWeeks(firstMon, n - 1)
  const weekEnd = addDays(weekStart, 4) // Friday
  return {
    start: weekStart,
    end: isBefore(weekEnd, monthEnd) ? weekEnd : monthEnd,
  }
}

function tryParseDate(text: string, today: Date): Date | null {
  const cleaned = text.replace(/(st|nd|rd|th)\b/gi, '').trim()

  // "4/10" or "04/10"
  const slashShort = cleaned.match(/^(\d{1,2})[/-](\d{1,2})$/)
  if (slashShort) {
    const m = parseInt(slashShort[1]) - 1
    const d = parseInt(slashShort[2])
    if (m >= 0 && m <= 11) {
      const date = nextOccurrence(m, d, today)
      if (date) return date
    }
  }

  // "4/10/2026"
  const slashFull = cleaned.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
  if (slashFull) {
    const y = parseInt(slashFull[3])
    const m = parseInt(slashFull[1]) - 1
    const day = parseInt(slashFull[2])
    if (m >= 0 && m <= 11 && isRealDay(y, m, day)) return new Date(y, m, day)
  }

  // "July 14" / "Jul 14"
  const monthDay = cleaned.match(/^(\w+)\s+(\d{1,2})$/i)
  if (monthDay) {
    const m = MONTH_MAP[monthDay[1].toLowerCase()]
    if (m !== undefined) {
      const date = nextOccurrence(m, parseInt(monthDay[2]), today)
      if (date) return date
    }
  }

  // "14 July"
  const dayMonth = cleaned.match(/^(\d{1,2})\s+(\w+)$/i)
  if (dayMonth) {
    const m = MONTH_MAP[dayMonth[2].toLowerCase()]
    if (m !== undefined) {
      const date = nextOccurrence(m, parseInt(dayMonth[1]), today)
      if (date) return date
    }
  }

  // ISO, full yyyy-mm-dd only: parseISO also reads a bare "23" as the year
  // 2300, which turned "December 21 to 23" into a 274-year range.
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) {
    const iso = parseISO(cleaned)
    if (isValid(iso)) return iso
  }

  return null
}

/** Is day `d` of month `m` (0-based) a real date in `year`? new Date()
 *  silently rolls "Feb 30" into March. */
function isRealDay(year: number, m: number, d: number): boolean {
  return d >= 1 && d <= new Date(year, m + 1, 0).getDate()
}

/** The next month/day on or after today when no year was typed. Feb 29 goes
 *  to the next leap year that has it, so "feb 29" always answers. */
function nextOccurrence(m: number, d: number, today: Date): Date | null {
  for (let year = today.getFullYear(); year <= today.getFullYear() + 8; year++) {
    if (!isRealDay(year, m, d)) continue
    const date = new Date(year, m, d)
    if (date >= today) return date
  }
  return null
}

/** Week `ord` of `month` this year, or next year once that week has fully
 *  passed. (Rolling as soon as the month had started sent "the second week of
 *  December", asked on Dec 9, to the following year.) A week already under way
 *  starts today. */
function upcomingWeekOfMonth(month: number, ord: number, today: Date): { start: Date; end: Date } {
  const thisYear = today.getFullYear()
  let week = getNthWeekOfMonth(month, ord, thisYear)
  if (isBefore(week.end, today)) week = getNthWeekOfMonth(month, ord, thisYear + 1)
  return { start: isBefore(week.start, today) ? today : week.start, end: week.end }
}

/** The date at the END of a phrase ("book 4/15", "take off december 21") or at
 *  its START ("jan 2 off"), trying two words then one. */
function dateAtEnd(text: string, today: Date): Date | null {
  const words = text.replace(/[,?!.]/g, '').trim().split(/\s+/)
  for (const n of [2, 1]) {
    if (words.length < n) continue
    const d = tryParseDate(words.slice(-n).join(' '), today)
    if (d) return d
  }
  return null
}
function dateAtStart(text: string, today: Date): Date | null {
  const words = text.replace(/[,?!.]/g, '').trim().split(/\s+/)
  for (const n of [2, 1]) {
    if (words.length < n) continue
    const d = tryParseDate(words.slice(0, n).join(' '), today)
    if (d) return d
  }
  return null
}

/** Does the text name a specific date anywhere ("Friday Jan 8", "on 4/15")? */
function hasExplicitDate(text: string, today: Date): boolean {
  // A month name followed by a day ("dec 21-23", "December 31") or a numeric
  // month/day ("4/15") names a date even when it is part of a range.
  const monthDay = new RegExp(`\\b(?:${Object.keys(MONTH_MAP).join('|')})\\s+\\d{1,2}\\b`)
  if (monthDay.test(text)) return true
  // Not dates: fractions of a day ("1/2 day", "half 3/4 days") and
  // hyphenated hour ranges ("9-5"). A day name in the text then still wins.
  const notADate = /^\d{1,2}-\d{1,2}$/
  const tokens = text.replace(/[,?!.]/g, '').split(/\s+/)
  const isFraction = (i: number) => /^\d\/\d$/.test(tokens[i]) && /^(?:day|days|hr|hrs|hour|hours)$/.test(tokens[i + 1] ?? '')
  return tokens.some(
    (t, i) =>
      (/\d/.test(t) && !notADate.test(t) && !isFraction(i) && tryParseDate(t, today) !== null) ||
      (i + 1 < tokens.length && /\d/.test(tokens[i + 1]) && tryParseDate(`${t} ${tokens[i + 1]}`, today) !== null),
  )
}

function extractDateRange(
  input: string,
  today: Date,
): { start: Date; end: Date; rolledForward?: boolean } | null {
  const lower = input.toLowerCase().trim()
  const thisYear = today.getFullYear()

  // --- Relative phrases ---

  // "tomorrow"
  if (/\bday\s+after\s+tomorrow\b/.test(lower)) return { start: addDays(today, 2), end: addDays(today, 2) }
  if (/\btomorrow\b/.test(lower)) return { start: addDays(today, 1), end: addDays(today, 1) }

  // "today"
  if (/\btoday\b/.test(lower)) return { start: today, end: today }

  // "next week"
  if (/\bnext\s+week\b/.test(lower) && !findMonthInText(lower)) {
    const mon = nextMonday(today)
    return { start: mon, end: nextFriday(mon) }
  }

  // "this week"
  if (/\bthis\s+week\b/.test(lower)) {
    const mon = startOfWeek(today, { weekStartsOn: 1 })
    // On a weekend this week's Mon–Fri is over; mean the coming one.
    if (isBefore(addDays(mon, 4), today)) {
      const next = nextMonday(today)
      return { start: next, end: addDays(next, 4) }
    }
    return { start: isBefore(mon, today) ? today : mon, end: addDays(mon, 4) }
  }

  // "in N weeks" / "N weeks from now"
  const nWeeks = lower.match(/\b(\d+)\s+weeks?\s+(from\s+now|out|away)\b/)
  if (nWeeks) {
    const w = parseInt(nWeeks[1])
    const mon = startOfWeek(addWeeks(today, w), { weekStartsOn: 1 })
    return { start: mon, end: addDays(mon, 4) }
  }

  // --- Nth week of month ---
  // "second week of December", "the 2nd week in July", "last week of October".
  // Only counts as resolved when the leading word is a REAL ordinal — otherwise
  // a filler word like "a" in "a week in August" matches (\w+) and must not
  // block the generic "a week in <month>" fallback below.
  const nthWeekMonth = lower.match(/(?:the\s+)?(\w+)\s+week\s+(?:of|in)\s+(\w+)/i)
  let nthWeekResolved = false
  if (nthWeekMonth) {
    const ord = ORDINAL_MAP[nthWeekMonth[1].toLowerCase()]
    const month = MONTH_MAP[nthWeekMonth[2].toLowerCase()]
    if (ord !== undefined && month !== undefined) {
      nthWeekResolved = true
      return upcomingWeekOfMonth(month, ord, today)
    }
  }

  // "week of December" / "a week in July" (defaults to first full week). The
  // (?!\s+\d) guard skips a specific date like "week of July 14", which the
  // dedicated "week of <date>" handler below resolves to that exact week.
  const weekInMonth = lower.match(/(?:a\s+)?week\s+(?:of|in|during)\s+([a-z]+)\b(?!\s+\d)/i)
  if (weekInMonth && !nthWeekResolved) {
    const month = MONTH_MAP[weekInMonth[1].toLowerCase()]
    if (month !== undefined) {
      return upcomingWeekOfMonth(month, 1, today)
    }
  }

  // "in December during the second week" / "in July the third week"
  const inMonthDuringWeek = lower.match(
    /(?:in|during)\s+(\w+)\s+(?:during\s+)?(?:the\s+)?(\w+)\s+week/i,
  )
  if (inMonthDuringWeek) {
    const month = MONTH_MAP[inMonthDuringWeek[1].toLowerCase()]
    const ord = ORDINAL_MAP[inMonthDuringWeek[2].toLowerCase()]
    if (month !== undefined && ord !== undefined) {
      return upcomingWeekOfMonth(month, ord, today)
    }
  }

  // "in December" / "during December" / "off in December" (whole month context → first full week)
  const offInMonth = lower.match(/(?:off|time\s+off|vacation|break)\s+(?:in|during)\s+(\w+)/i)
  if (offInMonth) {
    const month = MONTH_MAP[offInMonth[1].toLowerCase()]
    if (month !== undefined) {
      return upcomingWeekOfMonth(month, 1, today)
    }
  }

  // "the second week" (no month — assume current or next month)
  const justNthWeek = lower.match(/(?:the\s+)?(\w+)\s+week\b(?!\s+(?:of|in))/i)
  if (justNthWeek && !nthWeekMonth) {
    const ord = ORDINAL_MAP[justNthWeek[1].toLowerCase()]
    if (ord !== undefined) {
      const curMonth = today.getMonth()
      const { start, end } = getNthWeekOfMonth(curMonth, ord, thisYear)
      if (isBefore(end, today)) {
        const next = getNthWeekOfMonth(curMonth + 1, ord, thisYear)
        return next
      }
      return { start, end }
    }
  }

  // "[day] through/to [day]" with day names — "monday through friday", "wed to fri"
  for (const [startName, startDow] of Object.entries(DAY_MAP)) {
    for (const [endName, endDow] of Object.entries(DAY_MAP)) {
      const re = new RegExp(`${startName}\\s+(?:through|thru|to|-|–)\\s+${endName}`)
      if (re.test(lower)) {
        let d = addDays(today, 1)
        for (let i = 0; i < 7; i++) {
          if (getDay(d) === startDow) {
            let endD = d
            while (getDay(endD) !== endDow) endD = addDays(endD, 1)
            return { start: d, end: endD }
          }
          d = addDays(d, 1)
        }
      }
    }
  }

  // "next [day name]" / "this [day name]"
  for (const [name, dow] of Object.entries(DAY_MAP)) {
    const re = new RegExp(`\\b(?:next|this|coming)?\\s*${name}\\b`)
    // "Friday Jan 8": the explicit date wins over "the coming Friday".
    if (re.test(lower) && lower.length < 40 && !hasExplicitDate(lower, today)) {
      let d = addDays(today, 1)
      for (let i = 0; i < 7; i++) {
        if (getDay(d) === dow) return { start: d, end: d }
        d = addDays(d, 1)
      }
    }
  }

  // "week of July 14" / "week of 7/14"
  const weekOf = lower.match(/week\s+of\s+(.+)/i)
  if (weekOf) {
    const d = tryParseDate(weekOf[1].trim(), today)
    if (d) {
      const start = startOfWeek(d, { weekStartsOn: 1 })
      return { start, end: addDays(start, 4) }
    }
  }

  // --- Explicit date range patterns (high priority) ---

  // "July 4-6", "July 4th - 6th", "Jul 4 to 6", "december 15-19"
  const monthDayRange = lower.match(
    /(\w+)\s+(\d{1,2})(?:st|nd|rd|th)?\s*[-–]\s*(\d{1,2})(?:st|nd|rd|th)?/i,
  )
  if (monthDayRange) {
    const m = MONTH_MAP[monthDayRange[1].toLowerCase()]
    if (m !== undefined) {
      const d1 = parseInt(monthDayRange[2])
      const d2 = parseInt(monthDayRange[3])
      // Roll the whole range based on its END date, not its start. A range
      // only jumps to next year if its last day is already in the past; if
      // today falls inside the range we keep the current-year dates.
      const rolled = new Date(thisYear, m, d2) < today
      const year = rolled ? thisYear + 1 : thisYear
      let start = new Date(year, m, d1)
      let end = new Date(year, m, d2)
      if (end < start) [start, end] = [end, start]
      return { start, end, rolledForward: rolled }
    }
  }

  // "July 4th to July 6th", "Jul 4 through Jul 10"
  const monthDayToMonthDay = lower.match(
    /(\w+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(?:to|through|thru)\s+|\s*[-–]\s*)(\w+)\s+(\d{1,2})(?:st|nd|rd|th)?/i,
  )
  if (monthDayToMonthDay) {
    const m1 = MONTH_MAP[monthDayToMonthDay[1].toLowerCase()]
    const m2 = MONTH_MAP[monthDayToMonthDay[3].toLowerCase()]
    if (m1 !== undefined && m2 !== undefined) {
      const d1 = parseInt(monthDayToMonthDay[2])
      const d2 = parseInt(monthDayToMonthDay[4])
      // A range whose end month is before its start month genuinely crosses
      // the year boundary (e.g. "Dec 30 - Jan 3"), so the end is one year
      // after the start. Roll the whole range based on its END date: only
      // jump to next year if the last day is already past.
      const crossesYearEnd = m2 < m1
      const endYearAtThisYear = crossesYearEnd ? thisYear + 1 : thisYear
      const rolled = new Date(endYearAtThisYear, m2, d2) < today
      const year1 = rolled ? thisYear + 1 : thisYear
      const year2 = crossesYearEnd ? year1 + 1 : year1
      let start = new Date(year1, m1, d1)
      let end = new Date(year2, m2, d2)
      if (end < start) [start, end] = [end, start]
      return { start, end, rolledForward: rolled }
    }
  }

  // "4/14-4/17", "4/14 to 4/17"
  const slashRange = lower.match(/(\d{1,2})[/-](\d{1,2})\s*[-–]\s*(\d{1,2})[/-](\d{1,2})/)
  if (slashRange) {
    const m1 = parseInt(slashRange[1]) - 1
    const sd = parseInt(slashRange[2])
    const m2 = parseInt(slashRange[3]) - 1
    const ed = parseInt(slashRange[4])
    const s = new Date(thisYear, m1, sd)
    const e = new Date(thisYear, m2, ed)
    if (isValid(s) && isValid(e)) {
      // Same whole-range logic as the month/day range: a range whose end
      // month precedes its start month crosses the year boundary, and the
      // range only rolls to next year if its END date is already past.
      // Use a calendar-year roll (new Date(year+1, ...)), not addDays(±365).
      const crossesYearEnd = m2 < m1
      const endYearAtThisYear = crossesYearEnd ? thisYear + 1 : thisYear
      const rolled = new Date(endYearAtThisYear, m2, ed) < today
      const year1 = rolled ? thisYear + 1 : thisYear
      const year2 = crossesYearEnd ? year1 + 1 : year1
      let startD = new Date(year1, m1, sd)
      let endD = new Date(year2, m2, ed)
      if (endD < startD) [startD, endD] = [endD, startD]
      return { start: startD, end: endD, rolledForward: rolled }
    }
  }

  // --- Generic range with separator (fallback) ---
  // The start is the date at the end of the words before "to" ("book 4/15",
  // "take off december 21"); the end is the date at the start of the words
  // after it, or a bare day number in the start's month ("dec 28 to 3" rolls
  // into January).
  const separators = [/\s+to\s+/i, /\s+through\s+/i, /\s+thru\s+/i]
  for (const sep of separators) {
    const parts = lower.split(sep)
    if (parts.length === 2) {
      const startDate = dateAtEnd(parts[0], today)
      if (startDate) {
        let endDate = dateAtStart(parts[1], today)
        if (!endDate) {
          const numMatch = parts[1].trim().match(/^(\d{1,2})(?:st|nd|rd|th)?\b/)
          if (numMatch) {
            const day = parseInt(numMatch[1])
            const y = startDate.getFullYear()
            const m = startDate.getMonth()
            if (isRealDay(y, m, day)) endDate = new Date(y, m, day)
            const nextMonth = new Date(y, m + 1, 1)
            if (
              endDate &&
              endDate < startDate &&
              isRealDay(nextMonth.getFullYear(), nextMonth.getMonth(), day)
            ) {
              endDate = new Date(nextMonth.getFullYear(), nextMonth.getMonth(), day)
            }
          }
        }
        if (endDate && isValid(endDate)) {
          // Each side rolls to next year on its own; an end that lands before
          // the start belongs to the following year.
          while (endDate < startDate) {
            endDate = new Date(endDate.getFullYear() + 1, endDate.getMonth(), endDate.getDate())
          }
          return { start: startDate, end: endDate }
        }
      }
    }
  }

  // --- Single date tokens ---
  // A single date that lands in a future year is one tryParseDate rolled
  // forward because the same month/day already passed this year. Surface the
  // same "interpreting as next year" notice that ranges set.
  const singleRolled = (d: Date): boolean =>
    d.getFullYear() > thisYear && new Date(thisYear, d.getMonth(), d.getDate()) < today
  const tokens = lower.replace(/[,?!.]/g, '').split(/\s+/)
  for (let i = 0; i < tokens.length; i++) {
    const single = tryParseDate(tokens[i], today)
    if (single) return { start: single, end: single, rolledForward: singleRolled(single) }
    if (i + 1 < tokens.length) {
      const pair = tryParseDate(`${tokens[i]} ${tokens[i + 1]}`, today)
      if (pair) return { start: pair, end: pair, rolledForward: singleRolled(pair) }
    }
  }

  return null
}

function getBalanceSummary(state: AppState): string {
  const { vacation: v, sick: s, bank: b, total } = getEffectiveCurrentBalances(state)
  const bankLine = !state.policy.hideBankHours || b !== 0 ? `\n- Bank: **${fmt(b)}** hrs` : ''
  return `You currently have **${fmt(total)} total hours** available:\n- Vacation: **${fmt(v)}** hrs\n- Sick: **${fmt(s)}** hrs${bankLine}\n\nTime off through today is already included. Future plans only affect forecasts.`
}

function describeDateRange(start: Date, end: Date): string {
  if (start.getTime() === end.getTime()) return format(start, 'EEEE, MMM d')
  if (start.getMonth() === end.getMonth()) return `${format(start, 'MMM d')} – ${format(end, 'd')}`
  return `${format(start, 'MMM d')} – ${format(end, 'MMM d')}`
}

// Sub-0.01-hour shortfalls come from tier rates like 3.076 hrs/pp that don't
// round cleanly; treat them as zero so a precisely-covered trip doesn't read
// back as "0 hrs short".
const SHORTFALL_EPSILON = 0.01

function analyzeRange(
  state: AppState,
  start: Date,
  end: Date,
  hourSource: PlannedVacation['hourSource'] = 'any',
  hoursPerDay?: number,
) {
  const workDays = countWorkDays(start, end, state.policy)
  const requested: PlannedVacation = {
    id: '__chat_preview__',
    startDate: format(start, 'yyyy-MM-dd'),
    endDate: format(end, 'yyyy-MM-dd'),
    hourSource,
    locked: false,
    kind: 'planned',
    ...(hoursPerDay !== undefined ? { hoursPerDay } : {}),
  }
  // Measure what adding would actually save: overlapping planned entries merge
  // into one, and days they already cover aren't needed again.
  const preview = previewAddition(state, requested)
  if (preview.locked) {
    return { locked: preview.locked, workDays }
  }
  const proposedTrip = preview.trip
  const needed = preview.newHours
  const mergesWith = preview.overlapping
  state = preview.base

  const latestPlannedEnd = state.plannedVacations.reduce<Date>((latest, v) => {
    const e = parseISO(v.endDate)
    return e > latest ? e : latest
  }, end)
  const horizon = endOfYear(start) > latestPlannedEnd ? endOfYear(start) : latestPlannedEnd

  const impact = analyzeTripImpact(state, proposedTrip, horizon)
  const tripShort = impact.tripItselfShortfall < SHORTFALL_EPSILON ? 0 : impact.tripItselfShortfall
  const downstreamShort =
    impact.downstreamShortfall < SHORTFALL_EPSILON ? 0 : impact.downstreamShortfall
  const affordable = tripShort === 0 && downstreamShort === 0
  const conflictsLater = tripShort === 0 && downstreamShort > 0
  const allHolidayOrWeekend = workDays === 0
  // An explicit pool can't borrow from the others, so quote that pool alone.
  const poolAfter =
    hourSource === 'sick'
      ? impact.sickAfterTrip
      : hourSource === 'vacation'
        ? impact.vacationAfterTrip
        : hourSource === 'bank'
          ? impact.bankAfterTrip
          : impact.balanceAfterTrip
  const remaining = Math.max(0, poolAfter)
  const earliest =
    tripShort > 0 ? earliestAffordableTripStart(state, proposedTrip, parseISO(proposedTrip.startDate)) : null

  // Synthesised projection-shape for chat's existing string templates.
  // `totalAvailable` here is the hours available FOR the new hours (what is
  // left after them, plus them), so "X available, leaving Y" adds up even when
  // the request merges with time off already planned.
  const projection = {
    // A short pool ends at zero, so take the shortfall back off.
    totalAvailable: Math.max(0, poolAfter) + needed - tripShort,
    vacationBalance: impact.vacationAfterTrip,
    sickBalance: impact.sickAfterTrip,
    bankBalance: impact.bankAfterTrip,
  }

  return {
    locked: undefined,
    workDays,
    needed,
    mergesWith,
    projection,
    affordable,
    conflictsLater,
    allHolidayOrWeekend,
    cumulativeShortfall: tripShort + downstreamShort,
    tripShortfall: tripShort,
    downstreamShortfall: downstreamShort,
    remaining,
    earliest,
  }
}

function lockedReply(locked: PlannedVacation): ChatResponse {
  const label = describeDateRange(parseISO(locked.startDate), parseISO(locked.endDate))
  return {
    text: `Those dates overlap your **locked** time off (**${label}**), which can't be changed. Unlock it first if you want to change it.`,
  }
}

/** "1/2 day" is a half day and "9-5" is working hours, not dates. Rewrite
 *  them once so routing and date extraction read the same text. A range
 *  next to a month name ("dec 21-23", "21-23 dec") is a date range and stays. */
function normalizeChatText(text: string): string {
  const tokens = text.replace(/\b1\/2[\s-]?(days?)\b/g, 'half $1').split(/\s+/)
  const hourRange = /^\d{1,2}(?::\d{2})?(?:am|pm)?-\d{1,2}(?::\d{2})?(?:am|pm)?$/
  return tokens
    .filter((t, i) => {
      if (!hourRange.test(t)) return true
      // "dec 21-23" and "21-23 dec" are date ranges.
      const month = (w: string | undefined) => w !== undefined && MONTH_MAP[w.replace(/[.,]$/, '')] !== undefined
      return month(tokens[i - 1]) || month(tokens[i + 1])
    })
    .join(' ')
}

/** Hours per day for a partial day, or undefined for a full work day. */
function partialDayHours(text: string, hoursPerWorkDay: number): number | undefined {
  if (/\bhalf[\s-]?days?\b/.test(text)) return hoursPerWorkDay / 2
  const m = text.match(/\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/)
  if (!m) return undefined
  const hours = parseFloat(m[1])
  return hours > 0 && hours < hoursPerWorkDay ? hours : undefined
}

export function processChat(input: string, state: AppState): ChatResponse {
  const lower = normalizeChatText(
    input
      .toLowerCase()
      .trim()
      .replace(/[?!]+$/, '')
      .trim(),
  )
  const today = parseISO(getNowInZone(state.profile.timezone || 'America/New_York').isoDate)
  const hoursPerDay = state.policy.hoursPerWorkDay
  // Naming a specific date ("Dec 21-23", "4/15") makes it a question about
  // those dates, not about the balance or sick days in general.
  const namesDate = hasExplicitDate(lower, today)
  // "Dec 31" alone is a year-end question; "take December 31 off" is a date.
  const isYearEndQuestion =
    /\b(year.?end|end\s+of\s+(the\s+)?year|eoy)\b/.test(lower) ||
    (/\bdec(ember)?\s+31\b/.test(lower) &&
      !/\b(off|take|book|plan|schedule|leave|vacation|pto)\b/.test(lower))
  // Sick leave on specific dates is planned from the sick pool.
  const hourSource: PlannedVacation['hourSource'] = /\bsick\b/.test(lower) ? 'sick' : 'any'

  // --- Greetings ---
  if (/^(hi|hello|hey|yo|sup|good\s+(morning|afternoon|evening))\b/.test(lower)) {
    const total = getEffectiveCurrentBalances(state).total
    return {
      text: `Hey! You have **${fmt(total)} hours** available. What would you like to plan?\n\nYou can ask things like:\n- "Can I take the second week of December off?"\n- "Book 4/15-4/17"\n- "How many sick days can I take?"`,
    }
  }

  // --- Help ---
  if (/\b(help|what\s+can|how\s+do|commands|options|what\s+do)\b/.test(lower)) {
    return {
      text: `I understand natural language! Try:\n\n**Planning:**\n- "Take off the second week of December"\n- "Book 4/15 through 4/17"\n- "I want next Friday off"\n- "Schedule a week in July"\n\n**Checking:**\n- "Can I afford a week off in September?"\n- "Do I have enough for 12/15-12/19?"\n- "What happens if I take 3 sick days?"\n\n**Info:**\n- "What's my balance?"\n- "Year-end projection"\n- "How many sick days can I take?"`,
    }
  }

  // --- "Tell me more about [dates]" ---
  if (/\b(tell\s+me\s+more|more\s+details|breakdown|explain)\b/.test(lower)) {
    const range = extractDateRange(lower, today)
    if (range) {
      const label = describeDateRange(range.start, range.end)
      const a = analyzeRange(state, range.start, range.end, hourSource)
      if (a.locked) return lockedReply(a.locked)
      let text = `**Details for ${label}:**\n\n- **${a.workDays} work day${a.workDays !== 1 ? 's' : ''}**, ${fmt(a.needed)} hrs needed\n- Projected balance on ${format(range.start, 'MMM d')}: **${fmt(a.projection.totalAvailable)} hrs**\n- After time off: **${fmt(a.remaining)} hrs** remaining`
      if (a.projection.vacationBalance > 0)
        text += `\n\nBreakdown: ${fmt(a.projection.vacationBalance)} vacation + ${fmt(a.projection.sickBalance)} sick + ${fmt(a.projection.bankBalance)} bank`
      if (!a.affordable && a.earliest) {
        text += `\n\nYou'd need to wait until **${format(a.earliest, 'MMM d')}** to have enough.`
      }
      return {
        text,
        action: a.affordable
          ? {
              type: 'plan_vacation',
              startDate: format(range.start, 'yyyy-MM-dd'),
              endDate: format(range.end, 'yyyy-MM-dd'),
            }
          : undefined,
      }
    }
  }

  // --- Balance on a date ("what's my balance on dec 15", "how many sick
  // hours will I have on 3/1") --- a forecast, not a plan for that day.
  if (
    namesDate &&
    !isYearEndQuestion &&
    /\b(balance|will\s+i\s+have|remaining|left\s+on|show\s+me\s+my)\b/.test(lower) &&
    !/\b(take|off|book|plan|schedule|need|afford|enough|after|use|request|trip)\b/.test(lower)
  ) {
    const range = extractDateRange(lower, today)
    if (range) {
      const day = range.start
      const proj = projectBalance(state, day)
      const when = format(day, 'MMM d, yyyy')
      if (/\bsick\b/.test(lower)) {
        return { text: `Projected **sick balance on ${when}: ${fmt(proj.sickBalance)} hrs**, after time off already planned.` }
      }
      const bankLine =
        !state.policy.hideBankHours || proj.bankBalance !== 0
          ? `\n- Bank: **${fmt(proj.bankBalance)} hrs**`
          : ''
      return {
        text: `**Projected balance on ${when}: ${fmt(proj.totalAvailable)} hrs**, after time off already planned:\n- Vacation: **${fmt(proj.vacationBalance)} hrs**\n- Sick: **${fmt(proj.sickBalance)} hrs**${bankLine}`,
      }
    }
  }

  // --- Balance ---
  if (
    /\b(balance|how\s+many\s+hours|how\s+much\s+do\s+i\s+have|what.*hours|my\s+hours|what.*balance)\b/.test(
      lower,
    ) &&
    !/\bafford\b/.test(lower) &&
    !/\bsick\b/.test(lower) &&
    !isYearEndQuestion &&
    !namesDate
  ) {
    const summary = getBalanceSummary(state)
    const hireDate = parseISO(state.profile.hireDate)
    const yos = differenceInYears(today, hireDate)
    const tier = computeAccrualTier(state.policy, yos)
    const monthly = (tier.hoursPerPayPeriod * 30) / state.policy.payPeriodLengthDays
    return {
      text: `${summary}\n\nYou're earning **${fmt(tier.hoursPerPayPeriod)} hrs** per pay period (~${fmt(monthly)} hrs/month) at the **${tier.label}** tier.`,
    }
  }

  // --- Sick days ---
  // With specific dates it's a plan for those dates (from the sick pool),
  // handled with the other dated questions below.
  const isSickForfeitQuestion =
    /\b(lose|losing|forfeit|carry.?over|expire|roll\s*over|use\s+it\s+or\s+lose)\b/.test(lower)
  if (/\bsick\b/.test(lower) && (!namesDate || isSickForfeitQuestion)) {
    // Forfeiture / carry-over question — "will I lose sick hours?"
    if (
      /\b(lose|losing|forfeit|carry.?over|expire|roll\s*over|use\s+it\s+or\s+lose)\b/.test(lower)
    ) {
      const o = getSickOutlook(state)
      if (o.projectedForfeit > 0) {
        return {
          text: `Heads up — you're projected to **forfeit ${fmt(o.projectedForfeit)} sick hrs** on Jan 1. Sick hours above the **${fmt(o.carryoverCap ?? 0)}h** carry-over limit don't roll over and aren't paid out, so try to use them before year-end.`,
        }
      }
      return {
        text: `You're on track — your projected year-end sick balance (**${fmt(o.projectedYearEnd)} hrs**) is within the **${fmt(o.carryoverCap ?? o.maxBalance)}h** carry-over limit, so nothing would be forfeited on Jan 1.`,
      }
    }

    const available = getEffectiveCurrentBalances(state).sick
    const sickDays = Math.floor(Math.max(0, available) / hoursPerDay)
    const projected = getSickOutlook(state).projectedYearEnd

    if (isYearEndQuestion) {
      return {
        text: `Your projected **Dec 31 sick balance is ${fmt(projected)} hrs**, after scheduled time off. You have **${fmt(available)} sick hrs** available now.`,
      }
    }

    if (/\b(what\s+if|what\s+happens|if\s+i\s+(take|get))\b/.test(lower)) {
      const numMatch = lower.match(/(\d+)\s*(?:sick|days?)/)
      const count = numMatch ? parseInt(numMatch[1]) : 2
      const sickHoursUsed = count * hoursPerDay
      const afterSick = available - sickHoursUsed
      if (afterSick >= 0) {
        return {
          text: `**${count} sick day${count !== 1 ? 's' : ''}** would use ${fmt(sickHoursUsed)} sick hrs, leaving **${fmt(afterSick)} sick hrs** from your available-now balance. Future plans may also use this pool; specific dates are needed to check their impact.`,
        }
      }
      return {
        text: `**${count} sick day${count !== 1 ? 's' : ''}** would need ${fmt(sickHoursUsed)} sick hrs. Your available-now sick balance is **${fmt(available)} hrs**, so you'd be **${fmt(Math.abs(afterSick))} sick hrs short**. Vacation and bank hours are separate pools.`,
      }
    }

    return {
      text: `You have **${fmt(available)} sick hrs** available now, enough for **${sickDays} full sick day${sickDays !== 1 ? 's' : ''}** at ${fmt(hoursPerDay)} hrs/day. Today's time off is already included. With existing plans, your projected Dec 31 sick balance is **${fmt(projected)} hrs**.`,
    }
  }

  // --- Year-end ---
  if (isYearEndQuestion) {
    const yearEnd = endOfYear(today)
    const proj = projectBalance(state, yearEnd)
    const carryover = getCarryoverOutlook(state)
    const bankLine =
      !state.policy.hideBankHours || proj.bankBalance !== 0
        ? `\n- Bank: **${fmt(proj.bankBalance)} hrs**`
        : ''
    let text = `**Year-end projection (Dec 31):**\n- Vacation: **${fmt(proj.vacationBalance)} hrs**\n- Sick: **${fmt(proj.sickBalance)} hrs**${bankLine}`
    if (carryover.cap !== null) {
      if (carryover.projectedPayout > 0) {
        text += `\n\nAt the next carryover payout, **${fmt(carryover.projectedPayout)} vacation hrs** are projected to be paid out if unused (cap **${fmt(carryover.cap)} hrs**${carryover.payoutDate ? `; ${format(carryover.payoutDate, 'MMM d, yyyy')}` : ''}).`
      } else {
        text += `\n\nNo excess vacation payout is projected at the next carryover date (cap **${fmt(carryover.cap)} hrs**).`
      }
    }
    return { text }
  }

  // --- For everything else: try to extract dates first, then decide intent ---
  const range = extractDateRange(lower, today)
  // "How many hours do I need for …" is a question even though it says "need".
  const isHowMany = /\bhow\s+(many|much)\b/.test(lower)
  const isQuestion =
    isHowMany ||
    /\b(can\s+i|afford|enough|do\s+i\s+have|is\s+it\s+possible|able\s+to|will\s+i|would\s+i|could\s+i|should\s+i)\b/.test(
      lower,
    )
  const isRequest =
    !isHowMany &&
    (/\b(take\s+off|plan|schedule|book|i\s+want|i.?d\s+like|need|request|time\s+off|want\s+to|day\s+off|put\s+in|submit|use|block\s+off)\b/.test(
      lower,
    ) ||
      /\bthe\s+day\b/.test(lower))

  if (range) {
    const partial = partialDayHours(lower, hoursPerDay)
    const label =
      describeDateRange(range.start, range.end) + (partial !== undefined ? ` (${fmt(partial)} hrs/day)` : '')
    const a = analyzeRange(state, range.start, range.end, hourSource, partial)
    if (a.locked) return lockedReply(a.locked)
    const action = {
      type: 'plan_vacation' as const,
      startDate: format(range.start, 'yyyy-MM-dd'),
      endDate: format(range.end, 'yyyy-MM-dd'),
      ...(hourSource !== 'any' ? { hourSource } : {}),
      ...(partial !== undefined ? { hoursPerDay: partial } : {}),
    }
    const rolledNotice =
      (range.rolledForward
        ? `_Interpreting this as **${label}** (next year — that date already passed this year)._\n\n`
        : '') +
      (a.mergesWith.length > 0
        ? `_Overlaps time off you already planned (${a.mergesWith
            .map((v) => describeDateRange(parseISO(v.startDate), parseISO(v.endDate)))
            .join(', ')}); adding merges them, and only the new hours are counted._\n\n`
        : '')

    if (a.allHolidayOrWeekend) {
      return {
        text: `${rolledNotice}**${label}** falls entirely on weekends and/or holidays — **no PTO needed**. You'd have **${fmt(a.projection.totalAvailable)} hrs** available if you needed them.`,
      }
    }

    if (isHowMany && a.affordable) {
      return {
        text: `${rolledNotice}${label} is **${a.workDays} work day${a.workDays !== 1 ? 's' : ''}**: **${fmt(a.needed)} hrs** needed. You'll have **${fmt(a.projection.totalAvailable)} hrs** available, leaving **${fmt(a.remaining)} hrs** after.`,
        action,
      }
    }

    if (isQuestion && !isRequest) {
      if (a.affordable) {
        const tightness = a.remaining < 0.5 ? " — it's a tight fit with nothing to spare." : ''
        return {
          text: `${rolledNotice}**Yes.** ${label} is **${a.workDays} work day${a.workDays !== 1 ? 's' : ''}** (${fmt(a.needed)} hrs). You'll have **${fmt(a.projection.totalAvailable)} hrs** available, leaving **${fmt(a.remaining)} hrs** after.${tightness}`,
          action,
        }
      }
      if (a.conflictsLater) {
        return {
          text: `${rolledNotice}**Conflicts with later plans.** ${label} fits at the start (you'd have **${fmt(a.projection.totalAvailable)} hrs**, need **${fmt(a.needed)} hrs**) but adding it would leave you **${fmt(a.cumulativeShortfall)} hrs short** across your other planned time off.`,
        }
      }
      let text = `${rolledNotice}**Not enough hours.** ${label} needs **${fmt(a.needed)} hrs** (${a.workDays} days) but you'll only have **${fmt(a.projection.totalAvailable)} hrs** — **${fmt(a.tripShortfall)} hrs short**.`
      if (a.earliest) {
        text += `\n\nYou'd have enough by **${format(a.earliest, 'MMM d, yyyy')}** (${differenceInDays(a.earliest, range.start)} days later).`
      } else {
        text += `\n\nNot reachable within the next 3 years at your current accrual rate.`
      }
      return { text }
    }

    if (a.affordable) {
      const tightness = a.remaining < 0.5 ? ' — tight fit!' : ''
      return {
        text: `${rolledNotice}**${label}** — ${a.workDays} work day${a.workDays !== 1 ? 's' : ''}, **${fmt(a.needed)} hrs** needed. You'll have **${fmt(a.projection.totalAvailable)} hrs** available (**${fmt(a.remaining)} hrs** remaining after).${tightness}`,
        action,
      }
    }
    if (a.conflictsLater) {
      return {
        text: `${rolledNotice}**${label}** — fits at the start (**${fmt(a.projection.totalAvailable)} hrs** available, **${fmt(a.needed)} hrs** needed), but adding it would leave you **${fmt(a.cumulativeShortfall)} hrs short** for your other planned time off.`,
        action,
      }
    }
    let text = `${rolledNotice}**${label}** — ${a.workDays} work day${a.workDays !== 1 ? 's' : ''}, **${fmt(a.needed)} hrs** needed. You'd be **${fmt(a.tripShortfall)} hrs short** (only ${fmt(a.projection.totalAvailable)} hrs available).`
    if (a.earliest) {
      text += ` You could afford it by **${format(a.earliest, 'MMM d')}**.`
    }
    return { text, action }
  }

  if (isRequest || isQuestion) {
    return {
      text: `I'd love to help with that! I couldn't figure out the specific dates though. I understand:\n\n- **"the second week of December"**\n- **"4/15 to 4/17"** or **"April 15-17"**\n- **"next Friday"** or **"tomorrow"**\n- **"a week in July"**\n- **"Wednesday through Friday"**\n\nCould you rephrase with dates?`,
    }
  }

  // --- General conversation / thanks / acknowledgement ---
  if (
    /\b(thanks|thank\s+you|thx|ty|appreciate|great|perfect|awesome|cool|nice|ok|okay|got\s+it|sounds\s+good)\b/.test(
      lower,
    )
  ) {
    return {
      text: `You're welcome! Let me know if you need anything else — I'm here to help with planning, balance checks, or anything time-off related.`,
    }
  }

  if (/\b(bye|goodbye|see\s+ya|later|done|that.?s\s+all)\b/.test(lower)) {
    return { text: `Happy planning! Come back anytime you need help. Have a great day!` }
  }

  // --- True fallback ---
  return {
    text: `I'm here to help with time-off planning! I can:\n\n- **Plan time off** — "I want to take off the second week of December"\n- **Check affordability** — "Can I afford a week in September?"\n- **Answer questions** — "How many sick days can I take?"\n- **Project ahead** — "What's my year-end balance?"\n- **Quick info** — "What's my balance?"\n\nJust describe what you need in plain language!`,
  }
}
