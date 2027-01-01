import { format, parseISO } from 'date-fns'
import { getCurrentBalanceSummary } from '../lib/projection'
import { getNowInZone } from '../lib/timeUtils'
import type { AppState, PlannedVacation } from '../lib/types'
import type { Problem, Status } from './engine'
import { r2 } from './ledger'
import type { Notice } from './merge'

/** Every sentence linking can say, in one place. */

const date = (iso: string) => format(parseISO(iso), 'MMM d')
export function dates(v: { startDate: string; endDate: string }): string {
  if (v.startDate === v.endDate) return date(v.startDate)
  const sameMonth = v.startDate.slice(0, 7) === v.endDate.slice(0, 7)
  return `${date(v.startDate)} to ${sameMonth ? format(parseISO(v.endDate), 'd') : date(v.endDate)}`
}
const name = (v: PlannedVacation) => v.note?.trim() || (v.kind === 'logged_past' ? 'Your time off' : 'Your trip')
const hours = (n: number) => `${r2(n)} ${r2(n) === 1 ? 'hour' : 'hours'}`
const POOL = { vacation: 'vacation', sick: 'sick', bank: 'bank' } as const

export function describePlan(state: AppState): string {
  const today = getNowInZone(state.profile.timezone || 'America/New_York').isoDate
  const ahead = state.plannedVacations.filter((v) => v.kind !== 'logged_past' && v.endDate >= today).length
  const left = getCurrentBalanceSummary(state).available.total
  return `${ahead === 0 ? 'No trips' : ahead === 1 ? '1 trip' : `${ahead} trips`} ahead, ${hours(left)}`
}

export function describeNotice(n: Notice): string | null {
  switch (n.kind) {
    case 'both-changed': {
      const moved = dates(n.kept) !== dates(n.other)
      return `${name(n.kept)} was changed on two devices. Kept: ${moved ? dates(n.kept) : 'the first change'}.`
    }
    case 'deleted-and-changed':
      return `${name(n.kept)} was deleted on one device and changed on another. It's kept.`
    case 'logged-twice':
      return `${date('startDate' in n.kept ? n.kept.startDate : n.kept.date)} was entered on two devices. It counts once.`
    case 'same-day':
      return `You entered ${dates(n.entries[0])} on two devices with different hours. Both count.`
    case 'joined':
      return `Two trips that overlapped are now one: ${dates(n.kept)}.`
    case 'trimmed':
      return `${name(n.other)} overlapped a locked trip, so it gave up those days.`
    case 'typed':
      return `Your ${POOL[n.pool]} hours were changed on two devices. Kept: ${r2(n.kept)}, not ${r2(n.other)}.`
    case 'settings':
      return 'The same setting was changed on two devices. The first change is kept.'
    case 'payout':
      return 'Both devices changed hours around your yearly payout. Compare your hours with your pay slip.'
    case 'short':
      return `Two devices used the same last ${POOL[n.pool]} hours. ${hours(n.hours)} of your time off ${r2(n.hours) === 1 ? 'is' : 'are'} not covered.`
  }
}

export const STATUS: Record<Status, string> = {
  off: '',
  ok: 'Up to date.',
  sending: 'Sending your changes.',
  waiting: 'No connection. Your changes are saved here and go out later.',
  resting: 'Linking takes a break and tries again later. Your changes are saved here.',
  'wrong-date': "This device's date looks wrong. Linking waits until it's right.",
  update: 'Another device has a newer planner. Refresh this page to keep up.',
  'too-large': 'This plan is too large to link. Your changes are saved here only.',
  gone: '',
  problem: 'Something went wrong with linking, so it paused. Your changes are saved here.',
}

export const PROBLEM: Record<Problem, string> = {
  code: "This code doesn't work. It may be used or run out. Get a new one on your other device.",
  unreachable: 'No connection to the linking service. Try again in a moment.',
  resting: 'Linking takes a break today. Try again tomorrow, or use a backup file.',
  'too-large': 'This plan is too large to link. Use a backup file instead.',
  update: 'Your other device has a newer planner. Refresh this page, then use a new code.',
  same: 'This device is already linked to that plan.',
  busy: 'Your plan just changed. Try again.',
}

export function deviceName(): string {
  const ua = navigator.userAgent
  if (/iPhone/.test(ua)) return isHomeScreen() ? 'iPhone, home screen' : 'iPhone'
  if (isIos()) return isHomeScreen() ? 'iPad, home screen' : 'iPad'
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet'
  if (/Windows/.test(ua)) return 'Windows computer'
  if (/Mac OS X/.test(ua)) return 'Mac'
  if (/CrOS/.test(ua)) return 'Chromebook'
  return 'Computer'
}
export const isIos = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (/Mac OS X/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
export const isPhone = () => isIos() || /Android/.test(navigator.userAgent)
export const isHomeScreen = () =>
  (navigator as { standalone?: boolean }).standalone === true || window.matchMedia?.('(display-mode: standalone)').matches === true
