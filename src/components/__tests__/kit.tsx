/* Uses the whole app the way a person does: by name, in a computer or a phone
 * width, with invented data and a fixed Monday morning. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { vi } from 'vitest'
import App from '../../App'
import { defaultPolicy } from '../../lib/defaultPolicy'
import type { AppState, PlannedVacation } from '../../lib/types'

export const KEY = 'schedule-planner-state-v2'
export const ski: PlannedVacation = { id: 'ski', startDate: '2027-02-16', endDate: '2027-02-19', hourSource: 'any', note: 'Ski week', locked: false, kind: 'planned' }
export const portugal: PlannedVacation = { id: 'pt', startDate: '2027-05-17', endDate: '2027-05-28', hourSource: 'any', note: 'Portugal', customEmoji: '✈️', locked: true, kind: 'planned' }
export function seed(o: { profile?: object; policy?: object; plans?: PlannedVacation[]; log?: AppState['bankHoursLog'] } = {}): AppState {
  return {
    version: 2, savedAt: 1, theme: 'dark', showTour: false,
    profile: { displayName: 'Sam', hireDate: '2021-03-15', currentVacationHours: 96.4, currentSickHours: 24, currentBankHours: 6.5, lastPaydayDate: '2026-12-18', lastSyncDate: '2026-12-28', payoutsSettledThrough: '2026-12-27', timezone: 'America/New_York', lastExportDate: '2026-12-20', ...o.profile },
    policy: { ...defaultPolicy, ...o.policy }, plannedVacations: o.plans ?? [ski, portugal], bankHoursLog: o.log ?? [],
  } as AppState
}
export const NOW = '2026-12-28T06:42:00-05:00'
export function clock(t = NOW) { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(t)) }
let wideNow = true
export function setWide(w: boolean) {
  wideNow = w
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: (q: string) => ({ matches: /min-width/.test(q) ? wideNow : false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }) })
}
export async function settle(ms = 60) { await act(async () => { await new Promise((r) => setTimeout(r, ms)) }) }
export async function open(state: AppState | null = seed(), o: { wide?: boolean; now?: string; look?: boolean } = {}) {
  cleanup(); localStorage.clear(); clock(o.now); setWide(o.wide ?? true)
  if (state) localStorage.setItem(KEY, JSON.stringify(state))
  if (o.look !== false) localStorage.setItem('schedule-planner-look', '2')
  localStorage.setItem('schedule-planner-changelog-seen', '2099-01-01')
  taps = 0; typed = 0
  await act(async () => { render(<App />) })
  await settle(120)
}
export async function reopen() { cleanup(); taps = 0; typed = 0; await act(async () => { render(<App />) }); await settle(120) }
export let taps = 0, typed = 0
export const st = (): AppState => JSON.parse(localStorage.getItem(KEY)!)
export const count = () => `taps=${taps} typed=${typed}`
function pickOne(els: HTMLElement[], name: unknown) { if (!els.length) throw new Error('NOT FOUND ' + String(name)); return els[0] }
export async function tap(name: string | RegExp | HTMLElement, o: { in?: HTMLElement; n?: number; role?: string } = {}) {
  let el: HTMLElement
  if (name instanceof HTMLElement) el = name
  else {
    const q = o.in ? within(o.in) : screen
    const els = q.queryAllByRole(o.role ?? 'button', { name })
    el = o.n ? els[o.n] : pickOne(els, name)
    if (!el) throw new Error('NOT FOUND ' + String(name))
  }
  if ((el as HTMLButtonElement).disabled) throw new Error('DISABLED ' + String(name))
  taps++
  await act(async () => { fireEvent.pointerDown(el, { button: 0 }); fireEvent.mouseDown(el); fireEvent.pointerUp(el); fireEvent.mouseUp(el); fireEvent.click(el) })
  await settle(40)
}
export async function type(label: string | RegExp | HTMLElement, value: string) {
  const el = label instanceof HTMLElement ? label : (screen.queryAllByLabelText(label)[0] ?? screen.queryAllByPlaceholderText(label)[0])
  if (!el) throw new Error('NO FIELD ' + String(label))
  typed++
  await act(async () => { fireEvent.change(el, { target: { value } }) })
  await settle(30)
}
/** Visible text as lines, skipping sr-only. */
export function text(root: Element = document.body): string {
  const lines: string[] = []
  const block = new Set(['DIV', 'P', 'LI', 'H1', 'H2', 'H3', 'BUTTON', 'SECTION', 'DT', 'DD', 'TR', 'LABEL', 'UL', 'HEADER', 'NAV', 'MAIN', 'SUMMARY', 'OPTION', 'CAPTION'])
  let cur = ''
  const flush = () => { const t = cur.replace(/\s+/g, ' ').trim(); if (t) lines.push(t); cur = '' }
  const walk = (n: Node) => {
    if (n.nodeType === 3) { cur += n.textContent; return }
    if (!(n instanceof Element)) return
    if (n.classList.contains('sr-only') || n.tagName === 'STYLE') return
    if (n.tagName === 'DETAILS' && !(n as HTMLDetailsElement).open) { for (const c of n.children) if (c.tagName === 'SUMMARY') walk(c); return }
    if (n instanceof HTMLInputElement) { cur += ` [${n.type}:${n.type === 'checkbox' ? n.checked : n.value || n.placeholder}] `; return }
    if (n instanceof HTMLSelectElement) { cur += ` [select:${n.selectedOptions[0]?.textContent} | ${[...n.options].map((x) => x.textContent).join(' / ').slice(0, 160)}] `; return }
    const b = block.has(n.tagName) || n.tagName === 'text'
    if (b) flush()
    if (n.tagName === 'TD' || n.tagName === 'TH' || n.tagName === 'SPAN') cur += ' '
    n.childNodes.forEach(walk)
    if (b) flush()
  }
  walk(root); flush()
  return lines.join('\n')
}
export const dlg = () => { const d = screen.queryAllByRole('dialog'); return d[d.length - 1] as HTMLElement }
export const toastText = () => { const b = screen.queryAllByLabelText('Dismiss'); return b.map((x) => x.parentElement!.textContent).join(' | ') || '(no toast)' }
export { act, cleanup, fireEvent, screen, within }
