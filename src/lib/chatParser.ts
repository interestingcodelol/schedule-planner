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
import { answer, hrs as fmt, planName } from './answer'
import { glanceFacts } from './glance'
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
    /** It doesn't all fit, so adding it is a choice against the answer. */
    short?: true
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

const COUNT_MAP: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 }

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
): { start: Date; end: Date } | null {
  const lower = input.toLowerCase().trim()
  const thisYear = today.getFullYear()

  // --- A length and a first day ---
  // "two weeks from march 1", "3 days starting jan 5", "march 1 for 2 weeks",
  // "two weeks in may"
  const many = Object.keys(COUNT_MAP).join('|')
  const from = lower.match(new RegExp(`\\b(${many}|\\d{1,2})\\s+(week|(?:work\\s*)?day)s?\\s+(?:off\\s+)?(?:from|starting|beginning)\\s+(?:on\\s+)?(.+)`))
  const lasting = lower.match(new RegExp(`(.+?)\\s+for\\s+(${many}|\\d{1,2})\\s+(week|(?:work\\s*)?day)s?\\b`))
  const first = from ? dateAtStart(from[3], today) : lasting ? dateAtEnd(lasting[1], today) : null
  if (first) {
    const [count, unit] = from ? [from[1], from[2]] : [lasting![2], lasting![3]]
    const n = COUNT_MAP[count] ?? parseInt(count)
    if (n > 0) return { start: first, end: lastDayOff(first, n, unit === 'week') }
  }
  const weeksIn = lower.match(new RegExp(`\\b(${many}|\\d)\\s+weeks\\s+(?:off\\s+)?(?:in|during)\\s+([a-z]+)\\b`))
  const weeksMonth = weeksIn ? MONTH_MAP[weeksIn[2]] : undefined
  if (weeksIn && weeksMonth !== undefined) {
    const { start } = upcomingWeekOfMonth(weeksMonth, 1, today)
    const n = COUNT_MAP[weeksIn[1]] ?? parseInt(weeksIn[1])
    if (n > 0) return { start, end: lastDayOff(start, n, true) }
  }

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
      return { start, end }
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
      return { start, end }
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
      return { start: startD, end: endD }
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
  const tokens = lower.replace(/[,?!.]/g, '').split(/\s+/)
  for (let i = 0; i < tokens.length; i++) {
    const single = tryParseDate(tokens[i], today)
    if (single) return { start: single, end: single }
    if (i + 1 < tokens.length) {
      const pair = tryParseDate(`${tokens[i]} ${tokens[i + 1]}`, today)
      if (pair) return { start: pair, end: pair }
    }
  }

  return null
}

/** The last day of n weeks, or of n work days, that begin on `start`. A
 *  weekend at the end is left out. */
function lastDayOff(start: Date, n: number, weeks: boolean): Date {
  const weekend = (d: Date) => getDay(d) === 0 || getDay(d) === 6
  if (weeks) {
    let end = addDays(start, 7 * n - 1)
    while (weekend(end) && end > start) end = subDays(end, 1)
    return end
  }
  let end = start
  for (let left = weekend(start) ? n : n - 1; left > 0; ) {
    end = addDays(end, 1)
    if (!weekend(end)) left--
  }
  return end
}

function getBalanceSummary(state: AppState): string {
  const { vacation: v, sick: s, bank: b, total } = getEffectiveCurrentBalances(state)
  const bankLine = !state.policy.hideBankHours || b !== 0 ? `\n- Bank: **${fmt(b)}** hours` : ''
  const days = Math.round((total / state.policy.hoursPerWorkDay) * 10) / 10
  return `You have **${fmt(total)} hours** now, or ${days} days:\n- Vacation: **${fmt(v)}** hours\n- Sick: **${fmt(s)}** hours${bankLine}\n\nTime off you still have planned isn't taken off yet.`
}

/** Days in words, with the year when it isn't this one: "December 7 to 11",
 *  asked on December 26, is almost a year away. */
function describeDateRange(start: Date, end: Date, today: Date): string {
  const year = start.getFullYear() !== today.getFullYear() ? `, ${start.getFullYear()}` : ''
  if (start.getTime() === end.getTime()) return `${format(start, 'EEEE, MMM d')}${year}`
  if (start.getMonth() === end.getMonth()) return `${format(start, 'MMM d')} to ${format(end, 'd')}${year}`
  return `${format(start, 'MMM d')} to ${format(end, 'MMM d')}${year}`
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
  todayIso = format(new Date(), 'yyyy-MM-dd'),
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
  // The answer on the page never counts sick leave toward a yes, so say it here too.
  const strict =
    affordable && hourSource === 'any' && workDays > 0 && mergesWith.length === 0
      ? answer(state, { start: requested.startDate, end: requested.endDate, kind: 'off', hoursPerDay }, todayIso)
      : null
  const sickNote = strict && !strict.yes ? `\n\nOnly with sick hours, though. ${strict.sentence}` : ''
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
    sickNote,
    strict: sickNote ? strict : null,
    conflictsLater,
    allHolidayOrWeekend,
    cumulativeShortfall: tripShort + downstreamShort,
    tripShortfall: tripShort,
    downstreamShortfall: downstreamShort,
    remaining,
    earliest,
  }
}

function lockedReply(locked: PlannedVacation, today: Date): ChatResponse {
  const label = describeDateRange(parseISO(locked.startDate), parseISO(locked.endDate), today)
  return {
    text: `Those dates overlap your **locked** time off (**${label}**), which can't be changed. Unlock it first if you want to change it.`,
  }
}

/** "1/2 day" is a half day and "9-5" is working hours, not dates. Rewrite
 *  them once so routing and date extraction read the same text. A range
 *  next to a month name ("dec 21-23", "21-23 dec") is a date range and stays. */
function normalizeChatText(text: string): string {
  const dayNames = Object.keys(DAY_MAP).join('|')
  const tokens = text
    .replace(/\b1\/2[\s-]?(days?)\b/g, 'half $1')
    .replace(/\b(?:until|till|til)\b/g, 'to')
    // "march 3 and 4", "monday and tuesday": days in a row are one stretch.
    .replace(/\b(\d{1,2})(?:st|nd|rd|th)?\s*(?:and|&)\s*(\d{1,2})(?=(?:st|nd|rd|th)?\b)/g, (all, a, b) => (Number(b) === Number(a) + 1 ? `${a} to ${b}` : all))
    .replace(new RegExp(`\\b(${dayNames})\\s*(?:and|&)\\s*(${dayNames})\\b`, 'g'), (all, a, b) => ((DAY_MAP[a] + 1) % 7 === DAY_MAP[b] ? `${a} to ${b}` : all))
    .split(/\s+/)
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

const partOf = (hours: number | undefined, { start, end }: { start: Date; end: Date }) =>
  hours === undefined ? '' : ` (${fmt(hours)} hours${start.getTime() === end.getTime() ? '' : ' a day'})`

/** Hours per day for a partial day, or undefined for a full work day. */
function partialDayHours(text: string, hoursPerWorkDay: number): number | undefined {
  if (/\bhalf[\s-]?days?\b/.test(text)) return hoursPerWorkDay / 2
  const m = text.match(/\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/)
  if (!m) {
    // "leave at 2 pm": a work day is taken to begin at 8, as in the day panel.
    const leave = text.match(/\b(?:leave|off|stop|out)\s+(?:at|from|after)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/)
    if (leave) {
      const at = (parseInt(leave[1]) % 12) + (leave[3] === 'pm' ? 12 : 0) + parseInt(leave[2] ?? '0') / 60
      const left = 8 + hoursPerWorkDay - at
      return left > 0 && left < hoursPerWorkDay ? left : undefined
    }
    return /\b(afternoon|morning)\b/.test(text) && !/\bsick\b/.test(text) ? hoursPerWorkDay / 2 : undefined
  }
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
      text: `Just write what you need, like:\n- "Take off the second week of December"\n- "Can I afford a week in September?"\n- "Half day on January 15"\n- "I'm sick today"\n- "What's my balance on May 1?"\n- "How many sick days can I take?"`,
    }
  }

  // --- "Tell me more about [dates]" ---
  if (/\b(tell\s+me\s+more|more\s+details|breakdown|explain)\b/.test(lower)) {
    const range = extractDateRange(lower, today)
    if (range) {
      const partial = partialDayHours(lower, hoursPerDay)
      const label = describeDateRange(range.start, range.end, today) + partOf(partial, range)
      const a = analyzeRange(state, range.start, range.end, hourSource, partial, format(today, 'yyyy-MM-dd'))
      if (a.locked) return lockedReply(a.locked, today)
      let text = `**Details for ${label}:**\n\n- **${a.workDays} work day${a.workDays !== 1 ? 's' : ''}**, ${fmt(a.needed)} hours needed\n- Projected balance on ${format(range.start, 'MMM d')}: **${fmt(a.projection.totalAvailable)} hours**\n- After time off: **${fmt(a.remaining)} hours** remaining`
      if (a.projection.vacationBalance > 0)
        text += `\n\nBreakdown: ${fmt(a.projection.vacationBalance)} vacation + ${fmt(a.projection.sickBalance)} sick + ${fmt(a.projection.bankBalance)} bank`
      if (!a.affordable && a.earliest) {
        text += `\n\nYou'd need to wait until **${format(a.earliest, 'MMM d, yyyy')}** to have enough.`
      }
      return {
        text,
        action: a.affordable
          ? {
              type: 'plan_vacation',
              startDate: format(range.start, 'yyyy-MM-dd'),
              endDate: format(range.end, 'yyyy-MM-dd'),
              ...(hourSource !== 'any' ? { hourSource } : {}),
              ...(partial !== undefined ? { hoursPerDay: partial } : {}),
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
        return { text: `Projected **sick balance on ${when}: ${fmt(proj.sickBalance)} hours**, after time off already planned.` }
      }
      const bankLine =
        !state.policy.hideBankHours || proj.bankBalance !== 0
          ? `\n- Bank: **${fmt(proj.bankBalance)} hours**`
          : ''
      return {
        text: `**Projected balance on ${when}: ${fmt(proj.totalAvailable)} hours**, after time off already planned:\n- Vacation: **${fmt(proj.vacationBalance)} hours**\n- Sick: **${fmt(proj.sickBalance)} hours**${bankLine}`,
      }
    }
  }

  // --- Balance ---
  if (
    /\b(balance|how\s+many\s+hours|how\s+many\s+(?:\w+\s+)?days?\s+(?:off\s+)?(?:do\s+i\s+have|have\s+i|are|left)|how\s+much\s+do\s+i\s+(?:have|earn|get)|what.*hours|my\s+hours|bank\s+hours|what.*balance)\b/.test(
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
      text: `${summary}\n\nYou're earning **${fmt(tier.hoursPerPayPeriod)} hours** per pay period (~${fmt(monthly)} hours a month) at the **${tier.label.replace(/\s*[–-]\s*(?=\d)/, ' to ')}** step.`,
    }
  }

  // --- What comes next ---
  if (/\bpay\s?day\b/.test(lower) || (/\b(what|when)/.test(lower) && /\bnext\s+(?:time\s+off|days?\s+off|trip|vacation|holiday)\b/.test(lower))) {
    const f = glanceFacts(state, format(today, 'yyyy-MM-dd')).find((x) => x.id === (/\bpay\s?day\b/.test(lower) ? 'payday' : 'next'))
    if (f) return { text: `${f.name}: **${f.value}**. ${f.notes.join(', ')}.` }
  }

  // --- A trip, by its name ---
  const named = state.plannedVacations.find((v) => v.note && v.kind !== 'logged_past' && v.endDate >= format(today, 'yyyy-MM-dd') && lower.includes(v.note.toLowerCase()))
  if (/\b(cancel|remove|delete|move|change|unbook)\b/.test(lower) && !namesDate) {
    return { text: `I can add time off, but not change it. Press ${named ? `**${planName(named)}**` : 'the trip'} in your plans to move or remove it.` }
  }

  // --- Sick days ---
  // With specific dates it's a plan for those dates (from the sick pool),
  // handled with the other dated questions below.
  const isSickForfeitQuestion =
    /\b(lose|losing|forfeit|carry.?over|expire|roll\s*over|use\s+it\s+or\s+lose)\b/.test(lower)
  // "I'm sick", "call in sick tomorrow": that day, from the sick hours.
  const isSickDay =
    /\bsick\b/.test(lower) &&
    !/\b(how|what|if|lose|losing|forfeit|expire|balance|hours|days)\b/.test(lower) &&
    /\b(today|tomorrow|this\s+morning|i.?m|i\s+am|feel|feeling|call|calling|log)\b/.test(lower)
  if (/\bsick\b/.test(lower) && !isSickDay && (!namesDate || isSickForfeitQuestion)) {
    // Forfeiture / carry-over question — "will I lose sick hours?"
    if (
      /\b(lose|losing|forfeit|carry.?over|expire|roll\s*over|use\s+it\s+or\s+lose)\b/.test(lower)
    ) {
      const o = getSickOutlook(state)
      if (o.projectedForfeit > 0) {
        return {
          text: `**You'd lose ${fmt(o.projectedForfeit)} sick hours on January 1.** Sick hours above **${fmt(o.carryoverCap ?? 0)} hours** don't move into the new year and aren't paid out, so use them before then if you can.`,
        }
      }
      return {
        text: `You're on track. Your projected year-end sick balance (**${fmt(o.projectedYearEnd)} hours**) is within the **${fmt(o.carryoverCap ?? o.maxBalance)} hours** that move into the new year, so you lose nothing on January 1.`,
      }
    }

    const available = getEffectiveCurrentBalances(state).sick
    const sickDays = Math.floor(Math.max(0, available) / hoursPerDay)
    const projected = getSickOutlook(state).projectedYearEnd

    if (isYearEndQuestion) {
      return {
        text: `Your projected **Dec 31 sick balance is ${fmt(projected)} hours**, after scheduled time off. You have **${fmt(available)} sick hours** available now.`,
      }
    }

    if (/\b(what\s+if|what\s+happens|if\s+i\s+(take|get))\b/.test(lower)) {
      const numMatch = lower.match(/(\d+)\s*(?:sick|days?)/)
      const count = numMatch ? parseInt(numMatch[1]) : 2
      const sickHoursUsed = count * hoursPerDay
      const afterSick = available - sickHoursUsed
      if (afterSick >= 0) {
        return {
          text: `**${count} sick day${count !== 1 ? 's' : ''}** would use ${fmt(sickHoursUsed)} sick hours, leaving **${fmt(afterSick)} sick hours** from your available-now balance. Future plans may also use this pool; specific dates are needed to check their impact.`,
        }
      }
      return {
        text: `**${count} sick day${count !== 1 ? 's' : ''}** would need ${fmt(sickHoursUsed)} sick hours. Your available-now sick balance is **${fmt(available)} hours**, so you'd be **${fmt(Math.abs(afterSick))} sick hours short**. Vacation and bank hours are separate pools.`,
      }
    }

    return {
      text: `You have **${fmt(available)} sick hours** available now, enough for **${sickDays} full sick day${sickDays !== 1 ? 's' : ''}** at ${fmt(hoursPerDay)} hours a day. Today's time off is already included. With existing plans, your projected Dec 31 sick balance is **${fmt(projected)} hours**.`,
    }
  }

  // --- Year-end ---
  if (isYearEndQuestion) {
    const yearEnd = endOfYear(today)
    const proj = projectBalance(state, yearEnd)
    const carryover = getCarryoverOutlook(state)
    const bankLine =
      !state.policy.hideBankHours || proj.bankBalance !== 0
        ? `\n- Bank: **${fmt(proj.bankBalance)} hours**`
        : ''
    let text = `**Year-end projection (Dec 31):**\n- Vacation: **${fmt(proj.vacationBalance)} hours**\n- Sick: **${fmt(proj.sickBalance)} hours**${bankLine}`
    if (carryover.cap !== null) {
      if (carryover.isOver) {
        text += `\n\nAt the next pay-out over the yearly limit, **${fmt(carryover.projectedPayout)} vacation hours** are projected to be paid out if unused (limit **${fmt(carryover.cap)} hours**${carryover.payoutDate ? `; ${format(carryover.payoutDate, 'MMM d, yyyy')}` : ''}).`
      } else {
        text += `\n\nNo excess vacation payout is projected at the next pay-out date (limit **${fmt(carryover.cap)} hours**).`
      }
    }
    return { text }
  }

  // --- For everything else: try to extract dates first, then decide intent ---
  const range = extractDateRange(lower, today) ?? (isSickDay ? { start: today, end: today } : null)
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
      describeDateRange(range.start, range.end, today) + partOf(partial, range)
    const a = analyzeRange(state, range.start, range.end, hourSource, partial, format(today, 'yyyy-MM-dd'))
    const hours = hourSource === 'any' ? 'hours' : `${hourSource} hours`
    if (a.locked) return lockedReply(a.locked, today)
    const action = {
      type: 'plan_vacation' as const,
      startDate: format(range.start, 'yyyy-MM-dd'),
      endDate: format(range.end, 'yyyy-MM-dd'),
      ...(hourSource !== 'any' ? { hourSource } : {}),
      ...(partial !== undefined ? { hoursPerDay: partial } : {}),
    }
    const overlapNotice =
      a.mergesWith.length > 0
        ? `You already have ${a.mergesWith
            .map((v) => describeDateRange(parseISO(v.startDate), parseISO(v.endDate), today))
            .join(' and ')} off, so only the new hours count.\n\n`
        : ''

    if (a.allHolidayOrWeekend) {
      return {
        text: `${overlapNotice}**${label}** falls entirely on weekends and/or holidays, so **no hours needed**. You'd have **${fmt(a.projection.totalAvailable)} ${hours}** available if you needed them.`,
      }
    }

    if (isHowMany && a.affordable) {
      return {
        text: `${overlapNotice}${label} is **${a.workDays} work day${a.workDays !== 1 ? 's' : ''}**: **${fmt(a.needed)} ${hours}** needed. You'll have **${fmt(a.projection.totalAvailable)} ${hours}** available, leaving **${fmt(a.remaining)} ${hours}** after.${a.sickNote}`,
        action,
      }
    }

    if (isQuestion && !isRequest) {
      // One answer everywhere: the page says no when it would eat sick hours.
      if (a.affordable && a.strict) {
        return { text: `${overlapNotice}**${a.strict.word}.** ${label} is **${a.workDays} work day${a.workDays !== 1 ? 's' : ''}**. ${a.strict.sentence}${/sick/.test(a.strict.sentence) ? '' : ' Sick hours would cover the rest.'}`, action: { ...action, short: true } }
      }
      if (a.affordable) {
        const tightness = a.remaining < 0.5 ? " It's a tight fit, with nothing to spare." : ''
        return {
          text: `${overlapNotice}**Yes.** ${label} is **${a.workDays} work day${a.workDays !== 1 ? 's' : ''}** (${fmt(a.needed)} ${hours}). You'll have **${fmt(a.projection.totalAvailable)} ${hours}** available, leaving **${fmt(a.remaining)} ${hours}** after.${tightness}${a.sickNote}`,
          action,
        }
      }
      if (a.conflictsLater) {
        return {
          text: `${overlapNotice}**Not quite.** ${label} needs **${fmt(a.needed)} ${hours}**. You have them then, but your other plans would come up **${fmt(a.cumulativeShortfall)} hours short**.`,
        }
      }
      let text = `${overlapNotice}**Not enough hours.** ${label} needs **${fmt(a.needed)} ${hours}** (${a.workDays} day${a.workDays !== 1 ? 's' : ''}) but you'll only have **${fmt(a.projection.totalAvailable)} ${hours}**, **${fmt(a.tripShortfall)} ${hours} short**.`
      if (a.earliest) {
        text += `\n\nYou'd have enough by **${format(a.earliest, 'MMM d, yyyy')}** (${differenceInDays(a.earliest, range.start)} days later).`
      } else {
        text += `\n\nNot reachable within the next 3 years at your current accrual rate.`
      }
      return { text }
    }

    if (a.affordable) {
      const tightness = a.remaining < 0.5 ? ' A tight fit!' : ''
      return {
        text: `${overlapNotice}**${label}**: ${a.workDays} work day${a.workDays !== 1 ? 's' : ''}, **${fmt(a.needed)} ${hours}** needed. You'll have **${fmt(a.projection.totalAvailable)} ${hours}** available (**${fmt(a.remaining)} ${hours}** remaining after).${tightness}${a.sickNote}`,
        action,
      }
    }
    if (a.conflictsLater) {
      return {
        text: `${overlapNotice}**${label}**: **${fmt(a.needed)} ${hours}** needed. You have them then, but your other plans would come up **${fmt(a.cumulativeShortfall)} hours short**.`,
        action: { ...action, short: true },
      }
    }
    let text = `${overlapNotice}**${label}**: ${a.workDays} work day${a.workDays !== 1 ? 's' : ''}, **${fmt(a.needed)} ${hours}** needed. You'd be **${fmt(a.tripShortfall)} ${hours} short** (only ${fmt(a.projection.totalAvailable)} ${hours} available).`
    if (a.earliest) {
      text += ` You could afford it by **${format(a.earliest, 'MMM d, yyyy')}**.`
    }
    return { text, action: { ...action, short: true } }
  }

  if (isRequest || isQuestion) {
    return {
      text: `I couldn't figure out which days you mean. You can say:\n- "July 14 to 18" or "4/15 to 4/17"\n- "next Friday" or "tomorrow afternoon"\n- "the second week of December"\n- "two weeks from March 1"`,
    }
  }

  // --- General conversation / thanks / acknowledgement ---
  if (
    /\b(thanks|thank\s+you|thx|ty|appreciate|great|perfect|awesome|cool|nice|ok|okay|got\s+it|sounds\s+good)\b/.test(
      lower,
    )
  ) {
    return {
      text: `You're welcome! Ask away if you need anything else.`,
    }
  }

  if (/\b(bye|goodbye|see\s+ya|later|done|that.?s\s+all)\b/.test(lower)) {
    return { text: `Happy planning! Come back anytime you need help. Have a great day!` }
  }

  // --- True fallback ---
  return {
    text: `I didn't get that. You can ask:\n- "Can I take July 14 to 18 off?"\n- "I'm sick today"\n- "What's my balance?"\n- "When is my next payday?"`,
  }
}
