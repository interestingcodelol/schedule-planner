// @ts-expect-error the planner has no node types; jsdom's Blob can't be streamed, Node's can
import { Blob as NodeBlob } from 'node:buffer'
import { act as settle, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AppState } from '../../lib/types'
import type { BaseRecord, SavedCopy } from '../engine'

/** The real planner on screen, linked to another device through a pretend
 *  server with the same answers as linking-worker. */

const disk = vi.hoisted(() => ({ base: null as unknown, copies: [] as unknown[] }))
vi.mock('../../lib/indexedDb', async (real) => ({
  ...(await real<object>()),
  loadStateFromIdb: async () => null, loadLegacyStateFromIdb: async () => null, hasV2MigrationInIdb: async () => false,
  saveStateToIdb: async () => {}, clearIdbState: async () => {}, preserveStateForRecoveryInIdb: async () => {},
}))
vi.mock('../../components/UpdateBanner', () => ({ UpdateBanner: () => null }))
vi.mock('../store', async (real) => {
  const actual = await real<typeof import('../store')>()
  const browserStore = {
    ...actual.browserStore,
    readBase: async () => disk.base as BaseRecord | null,
    writeBase: async (b: BaseRecord | null) => { disk.base = structuredClone(b) },
    addCopy: async (c: SavedCopy) => { disk.copies.unshift(structuredClone(c)) },
  }
  return {
    ...actual, browserStore,
    readCopies: async () => disk.copies as SavedCopy[],
    dropCopy: async (id: string) => { disk.copies = disk.copies.filter((c) => (c as SavedCopy).id !== id) },
    dropAllCopies: async () => { disk.copies = [] },
    keepCopy: (state: AppState) => browserStore.addCopy({ id: 'kept', at: Date.now(), from: '', state }),
  }
})

import App from '../../App'
import { STORAGE_KEY } from '../../lib/storage'
import { getNowInZone } from '../../lib/timeUtils'
import { LinkEngine } from '../engine'
import { LINK_KEY } from '../store'
import { act, day, plan, trip } from './kit'

type Plan = { version: number; blob: Uint8Array; devices: { id: string; pass: string; label: string | null; ready: boolean }[]; slips: Record<string, string>; taken: string | null }
function pretendServer() {
  const plans = new Map<string, Plan>()
  const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))
  const say = (status: number, body: unknown, version = 0) => new Response(
    body instanceof Uint8Array ? (body.slice() as BodyInit) : status === 204 ? null : JSON.stringify(body),
    { status, headers: { 'x-linking': '1', 'x-now': String(Date.now()), 'x-version': String(version), 'content-type': body instanceof Uint8Array ? 'application/octet-stream' : 'application/json' } })
  const answer = (url: URL, init: RequestInit) => {
    const pass = new Headers(init.headers).get('authorization')!.slice(7)
    const body = init.body as Uint8Array | undefined
    const claim = /^\/link\/claim\/(.+)$/.exec(url.pathname)
    if (claim) {
      const p = [...plans.values()].find((x) => x.slips[claim[1]])
      if (!p || (p.taken && p.taken !== pass)) return say(404, {})
      if (!p.taken) p.devices.push({ id: `d${p.devices.length}`, pass, label: null, ready: false })
      p.taken = pass
      return say(200, { note: p.slips[claim[1]] })
    }
    const [, id, part, device] = /^\/link\/plans\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(url.pathname)!
    let p = plans.get(id)
    if (!p && init.method === 'PUT' && !part) {
      plans.set(id, { version: 1, blob: body!, devices: [{ id: 'd0', pass, label: null, ready: true }], slips: {}, taken: null })
      return say(200, {})
    }
    const me = p?.devices.find((d) => d.pass === pass)
    if (!p || !me) return say(404, {})
    p = plans.get(id)!
    if (part === 'slip') {
      p.slips = init.method === 'POST' ? Object.fromEntries((JSON.parse(new TextDecoder().decode(body)) as { place: string; note: string }[]).map((s) => [s.place, s.note])) : {}
      p.taken = null
      return say(200, { until: Date.now() + 600_000 })
    }
    if (part === 'devices' && init.method === 'GET') return say(200, { devices: p.devices.map((d) => ({ id: d.id, label: d.label, day: '2026-01-01', me: d === me, ready: d.ready })) })
    if (part === 'devices' && init.method === 'PUT') { me.label = b64(body!); me.ready = true; return say(200, {}) }
    if (part === 'devices') { p.devices = p.devices.filter((d) => d.id !== device); return say(200, {}) }
    if (init.method === 'DELETE') { plans.delete(id); return say(200, {}) }
    if (init.method === 'GET') return Number(url.searchParams.get('have')) === p.version ? say(204, null, p.version) : say(200, p.blob, p.version)
    if (Number(new Headers(init.headers).get('x-version')) !== p.version + 1) return say(409, {})
    p.version++
    p.blob = body!
    return say(200, {})
  }
  return { plans, fetch: (async (url: string, init: RequestInit) => answer(new URL(url), init)) as unknown as typeof fetch }
}
class NoLine {
  onclose?: (e: { code: number }) => void
  constructor() { setTimeout(() => this.onclose?.({ code: 1006 }), 1) }
  close() {}
  send() {}
}

const TODAY = getNowInZone('America/New_York').isoDate
const mine = (name = 'Robin') => plan({ displayName: name, lastPaydayDate: day(TODAY, -4), lastSyncDate: TODAY, payoutsSettledThrough: day(TODAY, -1) })
let server: ReturnType<typeof pretendServer>
let computer: { state: AppState | null; engine: LinkEngine }

function other(state: AppState): typeof computer {
  let base: BaseRecord | null = null
  let link: ReturnType<typeof JSON.parse> = null
  const me = { state } as typeof computer
  me.engine = new LinkEngine({
    net: { fetch: server.fetch, WebSocket: NoLine as never, origin: location.origin }, name: 'Windows computer',
    store: { readLink: () => link, writeLink: (l) => { link = l }, readBase: async () => base, writeBase: async (b) => { base = b }, addCopy: async () => {} },
    planner: { read: () => ({ state: me.state, saved: true }), replace: async (from, to) => { if (me.state !== from) return false; me.state = to; return true } },
    pauses: { settle: 20, poll: 60, codePoll: 30 },
  })
  return me
}
const stored = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as AppState | null
const typeCode = async (code: string) => {
  fireEvent.change(await screen.findByLabelText('Code'), { target: { value: code } })
  fireEvent.click(screen.getByRole('button', { name: 'Link' }))
}

beforeEach(async () => {
  localStorage.clear()
  disk.base = null
  disk.copies = []
  server = pretendServer()
  vi.stubGlobal('fetch', server.fetch)
  vi.stubGlobal('Blob', NodeBlob)
  vi.stubGlobal('WebSocket', NoLine)
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_: string, __: unknown, hold: () => Promise<void>) => hold() } })
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  computer = other(act.add(mine(), trip(day(TODAY, 30), day(TODAY, 34), { note: 'Portugal' })))
  await computer.engine.start()
})
afterEach(() => {
  computer.engine.stop()
  cleanup()
  vi.unstubAllGlobals()
  history.replaceState(null, '', '/')
})

it('an empty planner is linked with a typed code, shows the plan and sends its own changes', async () => {
  const code = await computer.engine.makeCode()
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: /^I have a code/ }))
  await typeCode(code.typed.toLowerCase())
  await waitFor(() => expect(stored()?.plannedVacations[0]?.note).toBe('Portugal'), { timeout: 5000 })
  expect(localStorage.getItem(LINK_KEY)).not.toBeNull()
  await waitFor(() => expect(computer.engine.view.linked).toBe(true), { timeout: 3000 })
  // This network blocks the open line, and the list is there all the same.
  fireEvent.click(await screen.findByLabelText('Open settings'))
  fireEvent.click(await screen.findByRole('tab', { name: 'Devices' }))
  expect(await screen.findByText('Windows computer')).toBeTruthy()
  expect(await screen.findByText('This device')).toBeTruthy()
  computer.state = act.add(computer.state!, trip(day(TODAY, 60), day(TODAY, 62), { note: 'Lake' }))
  computer.engine.changed()
  await wait(200)
  await settle(async () => { window.dispatchEvent(new Event('online')) })
  await waitFor(() => expect(stored()?.plannedVacations).toHaveLength(2), { timeout: 5000 })
}, 20_000)

it('a scanned link asks first, takes the code out of the address, and keeps the plan not chosen', async () => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...mine('Rob'), savedAt: 1 }))
  const code = await computer.engine.makeCode()
  history.replaceState(null, '', new URL(code.link).hash)
  render(<App />)
  const yes = await screen.findByRole('button', { name: 'Link this computer' })
  expect(location.hash).toBe('')
  expect([...server.plans.values()][0].taken).toBeNull()
  fireEvent.click(yes)
  fireEvent.click(await screen.findByRole('button', { name: /The one from your Windows computer.*1 trip ahead/ }, { timeout: 5000 }))
  await waitFor(() => expect(stored()?.profile.displayName).toBe('Robin'), { timeout: 5000 })
  expect((disk.copies[0] as SavedCopy).state.profile.displayName).toBe('Rob')
}, 20_000)

it('a balance typed in Settings is noted, so linked devices can add it up', async () => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...mine(), savedAt: 1 }))
  render(<App />)
  fireEvent.click(await screen.findByLabelText('Open settings'))
  const field = within(await screen.findByRole('dialog', { name: 'Settings' })).getByDisplayValue(String(mine().profile.currentVacationHours))
  fireEvent.change(field, { target: { value: '90' } })
  await waitFor(() => expect((stored() as AppState & { balanceEdits?: { set: object }[] }).balanceEdits?.at(-1)?.set).toEqual({ vacation: 90 }), { timeout: 4000 })
}, 20_000)

it('the computer shows a code, hears the phone join, and can unlink it', async () => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...mine('Rob'), savedAt: 1 }))
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: 'Link it' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Link a phone' }))
  const shown = await screen.findByLabelText(/^Code( \S){10,}/, {}, { timeout: 5000 })
  await waitFor(() => expect(screen.getByLabelText('Code to scan')).toBeTruthy())
  const phone = other(mine())
  phone.state = null
  await phone.engine.start()
  const { readCode } = await import('../secret')
  await phone.engine.join(readCode(shown.textContent!)!)
  await phone.engine.finishJoin('theirs')
  expect(await screen.findByText('Windows computer is linked', {}, { timeout: 9000 })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  await waitFor(() => expect(screen.getByText('Linked devices')).toBeTruthy())
  fireEvent.click((await screen.findAllByRole('button', { name: 'Unlink Windows computer' }))[0])
  fireEvent.click(screen.getByRole('button', { name: 'Unlink' }))
  await waitFor(() => expect([...server.plans.values()][0].devices).toHaveLength(1))
  phone.engine.stop()
}, 30_000)

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
