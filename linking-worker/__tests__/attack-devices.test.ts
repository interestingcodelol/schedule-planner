import { randomBytes } from 'node:crypto'
import { generateDemoState } from '../../src/lib/demoData'
import { afterEach, describe, expect, it } from 'vitest'
import type { AppState } from '../../src/lib/types'
import { LinkEngine, type BaseRecord, type LinkRecord, type SavedCopy } from '../../src/linking/engine'
import type { Notice } from '../../src/linking/merge'
import { hasOwnChanges } from '../../src/linking/merge'
import { poolsOf } from '../../src/linking/ledger'
import { readCode } from '../../src/linking/secret'
import { act, day, plan, trip } from '../../src/linking/__tests__/kit'
import { getNowInZone } from '../../src/lib/timeUtils'
// @ts-expect-error a plain script without types
import { start, stopAll } from './server.mjs'

const TODAY = getNowInZone('America/New_York').isoDate
const fresh = (over = {}) => plan({ lastPaydayDate: day(TODAY, -4), lastSyncDate: TODAY, payoutsSettledThrough: day(TODAY, -1), ...over }, { carryoverCapStrategy: 'unlimited' })
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(ok: () => boolean, what: string, ms = 8000) {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error(`never: ${what}`)
    await wait(10)
  }
}

let devices: Device[] = []
afterEach(async () => {
  devices.forEach((d) => d.engine.stop())
  devices = []
  await stopAll()
})

/** A phone or computer: its own storage, its own signal, its own screen. */
class Device {
  state: AppState | null
  link: LinkRecord | null = null
  base: BaseRecord | null = null
  copies: SavedCopy[] = []
  notices: Notice[] = []
  online = true
  liveBlocked = false
  /** Do something to an answer on its way back. */
  tamper: ((r: Response, url: string, method: string) => Response | null | Promise<Response | null>) | null = null
  sends = 0
  calls = 0
  engine!: LinkEngine
  name: string
  origin: string
  constructor(origin: string, name: string, state: AppState | null) {
    this.origin = origin
    this.name = name
    this.state = state
    devices.push(this)
    this.boot()
  }
  boot() {
    const me = () => this
    const Live = class extends WebSocket {
      constructor(url: string, protocols: string[]) {
        super(me().online && !me().liveBlocked ? url : 'ws://127.0.0.1:9', protocols)
        me().sockets.add(this)
      }
    }
    this.engine = new LinkEngine({
      name: this.name,
      net: {
        origin: this.origin, WebSocket: Live as unknown as typeof WebSocket,
        fetch: (async (url: string, init: RequestInit) => {
          this.calls++
          if (!this.online) throw new TypeError('no signal')
          if (init.method === 'PUT' && !url.includes('/devices')) this.sends++
          const r = await fetch(url, init)
          const out = this.tamper ? await this.tamper(r, url, init.method!) : r
          if (!out) throw new TypeError('lost on the way')
          return out
        }) as typeof fetch,
      },
      store: {
        readLink: () => this.link,
        writeLink: (l) => { this.link = l && structuredClone(l) },
        readBase: async () => this.base && structuredClone(this.base),
        writeBase: async (b) => { this.base = b && structuredClone(b) },
        addCopy: async (c) => { this.copies.push(c) },
      },
      planner: {
        read: () => ({ state: this.state, saved: true }),
        replace: async (from, to) => {
          if (this.state !== from) return false
          this.state = to
          this.engine.changed()
          return true
        },
      },
      onNotices: (n) => this.notices.push(...n),
      pauses: { settle: 15, unsaved: 10, poll: 150, codePoll: 60, retry: [40, 80, 150], liveAgain: 60_000, hidden: 50 },
    })
  }
  view() { return this.engine.view }
  sockets = new Set<WebSocket>()
  signal(on: boolean) {
    this.online = on
    if (!on) {
      this.sockets.forEach((s) => s.close())
      this.sockets.clear()
    } else this.engine.wake()
  }
  /** Close the planner and open it again: only what was stored comes back. */
  async reopen() {
    this.engine.stop()
    this.sockets.forEach((s) => s.close())
    this.state = this.state && JSON.parse(JSON.stringify(this.state))
    this.boot()
    await this.engine.start()
  }
  do(fn: (s: AppState) => AppState) {
    this.state = fn(this.state!)
    this.engine.changed()
  }
}

const samePlan = (a: Device, b: Device) => !!a.state && !!b.state && !hasOwnChanges(a.state, b.state) && !hasOwnChanges(b.state, a.state)
const settled = (...list: Device[]) => until(() => list.every((d) => samePlan(list[0], d) && !!d.base && !hasOwnChanges(d.base.state, d.state!)), 'all the same')

async function server(swap = {}) {
  const s = start(swap)
  return { ...s, origin: (await s.mf.ready).origin as string }
}

async function pair(origin: string, a: Device, name = 'iPhone', state: AppState | null = null, typed = true) {
  await a.engine.start()
  const code = await a.engine.makeCode()
  const b = new Device(origin, name, state)
  await b.engine.start()
  await b.engine.join(readCode(typed ? code.typed : code.link)!)
  await b.engine.finishJoin('theirs')
  await until(() => a.view().linked, 'computer hears it')
  await a.engine.closeCode()
  return b
}


describe('0. the same steps without the fault pass (the harness is not the cause)', () => {
  it('0a edited, answered, edited again; deleted; then cleared and a demo opened', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    await settled(pc, phone)
    phone.do((s) => act.add(s, trip(day(TODAY, 30), day(TODAY, 34), { note: 'Rome' })))
    await settled(pc, phone)
    phone.signal(false)
    phone.do((s) => act.edit(s, s.plannedVacations[0].id, { startDate: day(TODAY, 60), endDate: day(TODAY, 64), note: 'Paris' }))
    phone.do((s) => ({ ...s, profile: { ...s.profile, currentVacationHours: 80 } }))
    phone.signal(true)
    await settled(pc, phone)
    expect(pc.state!.plannedVacations[0].note).toBe('Paris')
    expect(poolsOf(pc.state!).vacation).toBe(80)
    phone.state = null
    await phone.engine.cleared()
    await phone.reopen()
    phone.state = generateDemoState()
    phone.engine.changed()
    await wait(800)
    expect(pc.state!.plannedVacations[0].note).toBe('Paris')
  })
})

describe('1. a device against its own send', () => {
  /** The phone's change arrives, its answer does not (signal drops, or the app is put away). */
  async function lost(phone: Device, change: (s: AppState) => AppState) {
    let arrived = false
    phone.tamper = async (r, _url, method) => {
      if (method !== 'PUT') return r
      arrived = true
      return null
    }
    phone.do(change)
    await until(() => arrived, 'the server has it')
  }
  it('1a edited again before the answer: the newer edit stays', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    await settled(pc, phone)
    await lost(phone, (s) => act.add(s, trip(day(TODAY, 30), day(TODAY, 34), { note: 'Rome' })))
    phone.signal(false)
    phone.do((s) => act.edit(s, s.plannedVacations[0].id, { startDate: day(TODAY, 60), endDate: day(TODAY, 64), note: 'Paris' }))
    phone.tamper = null
    phone.signal(true)
    await settled(pc, phone)
    expect(phone.state!.plannedVacations[0]).toMatchObject({ note: 'Paris', startDate: day(TODAY, 60) })
  })
  it('1b closed right after a change, opened again, trip deleted: it stays deleted', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    await settled(pc, phone)
    await lost(phone, (s) => act.log(s, trip(TODAY, TODAY, { hourSource: 'sick' })))
    phone.engine.stop()
    phone.state = act.remove(phone.state!, phone.state!.plannedVacations[0].id)
    phone.tamper = null
    await phone.reopen()
    await settled(pc, phone)
    expect(phone.state!.plannedVacations).toHaveLength(0)
    expect(poolsOf(phone.state!).sick).toBe(48)
  })
  it('1c a balance typed again before the answer', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    await settled(pc, phone)
    await lost(phone, (s) => act.type(s, { vacation: 100 }))
    phone.signal(false)
    phone.do((s) => act.type(s, { vacation: 90 }))
    phone.tamper = null
    phone.signal(true)
    await settled(pc, phone)
    expect(poolsOf(phone.state!).vacation).toBe(90)
  })
  it('1d a restored backup, answer lost: its hours count once', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    await settled(pc, phone)
    await lost(phone, (s) => ({ ...s, profile: { ...s.profile, currentVacationHours: 80 } }))
    phone.tamper = null
    await settled(pc, phone)
    expect([poolsOf(phone.state!).vacation, poolsOf(pc.state!).vacation]).toEqual([80, 80])
  })
  it('1e reload between showing a merge and noting it, with one more edit: hours once', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    await settled(pc, phone)
    phone.signal(false)
    pc.do((s) => ({ ...s, profile: { ...s.profile, currentVacationHours: 80 } }))
    await until(() => pc.base!.version >= 2, 'sent')
    // The phone stores the merged plan, the user adds a trip, and the page goes before the second note.
    phone.do((s) => act.add(s, trip(day(TODAY, 90), day(TODAY, 91))))
    const old = structuredClone(phone.base)!
    phone.signal(true)
    await settled(pc, phone)
    phone.engine.stop()
    // Exactly what engine.step stored before it swapped the plan.
    phone.base = { ...old, next: { version: 2, state: structuredClone(pc.state!), ids: pc.base!.ids, from: act.add(old.state, phone.state!.plannedVacations[0]), merged: structuredClone(phone.state!) } }
    phone.state = act.add(phone.state!, trip(day(TODAY, 120), day(TODAY, 121)))
    await phone.reopen()
    await settled(pc, phone)
    expect(poolsOf(phone.state!).vacation).toBe(80)
  })
})

describe('2. clearing or switching a device, page closed half way', () => {
  it('2a "start over" while a call hangs, page reloaded, demo opened: the computer keeps its plan', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', act.add(fresh(), trip(day(TODAY, 30), day(TODAY, 34), { note: 'Portugal' })))
    const phone = await pair(origin, pc)
    await settled(pc, phone)
    // A call is under way on a slow line.
    phone.tamper = () => new Promise(() => {})
    void phone.engine.loadDevices()
    phone.do((s) => act.edit(s, s.plannedVacations[0].id, { note: 'Portugal' }))
    phone.do((s) => act.add(s, trip(day(TODAY, 70), day(TODAY, 71))))
    await wait(100)
    phone.state = null
    void phone.engine.cleared()
    await wait(100)
    phone.tamper = null
    await phone.reopen()
    phone.state = fresh({ displayName: 'Demo User', currentVacationHours: 33 })
    phone.engine.changed()
    await wait(1500)
    expect(pc.state!.profile.displayName).toBe('Robin')
    expect(pc.state!.plannedVacations.map((v) => v.note)).toContain('Portugal')
  })
  it('2b joining another plan, page closed before the end: the old plan on the other device stays', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', act.add(fresh(), trip(day(TODAY, 30), day(TODAY, 34), { note: 'Portugal' })))
    const phone = await pair(origin, pc)
    await settled(pc, phone)
    const other = new Device(origin, 'Other', act.add(fresh({ displayName: 'Sam', currentVacationHours: 5 }), trip(day(TODAY, 50), day(TODAY, 51), { note: 'Sam trip' })))
    await other.engine.start()
    await phone.engine.join(readCode((await other.engine.makeCode()).typed)!)
    phone.tamper = () => new Promise(() => {})
    void phone.engine.finishJoin('theirs')
    await until(() => phone.state!.profile.displayName === 'Sam', 'shown')
    await wait(50)
    phone.tamper = null
    await phone.reopen()
    await wait(1500)
    expect(pc.state!.profile.displayName).toBe('Robin')
    expect(pc.state!.plannedVacations.map((v) => v.note)).toEqual(['Portugal'])
  })
})

describe('2. more', () => {
  it('2c "Reset to demo data" in Settings on a linked phone: the computer keeps its plan, or at least a copy', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', act.add(fresh(), trip(day(TODAY, 30), day(TODAY, 34), { note: 'Portugal' })))
    const phone = await pair(origin, pc)
    await settled(pc, phone)
    phone.do(() => generateDemoState())
    await wait(1200)
    expect({ name: pc.state!.profile.displayName, kept: pc.state!.plannedVacations.some((v) => v.note === 'Portugal') || pc.copies.length > 0, told: pc.notices.length })
      .toMatchObject({ name: 'Robin', kept: true })
  })
})

describe('3. a plan the other device cannot read', () => {
  it('3a an entry of a kind this planner does not know is not thrown away for everyone', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    await settled(pc, phone)
    phone.do((s) => act.add(s, trip(day(TODAY, 30), day(TODAY, 34), { hourSource: 'holiday' as 'any', note: 'New kind' })))
    await wait(1500)
    expect(phone.state!.plannedVacations.map((v) => v.note)).toEqual(['New kind'])
  })
  it('3b a copy damaged on the server: what only the sender had is not lost', async () => {
    const { origin, call } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    await settled(pc, phone)
    pc.signal(false)
    phone.do((s) => act.log(s, trip(TODAY, TODAY, { hourSource: 'sick' })))
    await until(() => phone.base!.version >= 2 && phone.base!.state.plannedVacations.length === 1, 'sent')
    phone.signal(false)
    const junk = randomBytes(2077)
    junk[0] = 1
    await call('PUT', `/link/plans/${pc.link!.id}`, pc.link!.pass, junk, { 'x-version': String(phone.base!.version + 1) })
    pc.signal(true)
    await until(() => pc.base!.version > phone.base!.version + 1, 'computer wrote over it')
    phone.signal(true)
    await settled(pc, phone)
    expect(phone.state!.plannedVacations).toHaveLength(1)
  })
  it('3c a broken list of typed balances does not stop linking for good without a word', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    await settled(pc, phone)
    const heard: unknown[] = []
    const hear = (e: unknown) => { heard.push(e) }
    process.on('unhandledRejection', hear)
    phone.do((s) => ({ ...act.add(s, trip(day(TODAY, 60), day(TODAY, 62))), balanceEdits: [null] }) as unknown as AppState)
    await wait(800)
    pc.do((s) => act.add(s, trip(day(TODAY, 90), day(TODAY, 92))))
    await wait(800)
    process.off('unhandledRejection', hear)
    expect({ seen: pc.state!.plannedVacations.length, status: pc.view().status, throws: heard.length }).toEqual({ seen: 2, status: 'ok', throws: 0 })
  })
})

describe('4. caps and signal', () => {
  it('4a past the calls of the day a device rests; it is not unlinked', async () => {
    const { origin } = await server({ 'callsPerPlanPerDay: 2000': 'callsPerPlanPerDay: 25' })
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    await settled(pc, phone)
    for (let i = 0; i < 30; i++) await phone.engine.loadDevices()
    await wait(100)
    expect(phone.link).not.toBeNull()
    expect(phone.view().status).not.toBe('gone')
  })
  it('4b opened again without signal after the code ran out: a phone that joined stays linked', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    pc.liveBlocked = true
    await pc.engine.start()
    const code = await pc.engine.makeCode()
    pc.engine.stop()
    const phone = new Device(origin, 'iPhone', null)
    await phone.engine.start()
    await phone.engine.join(readCode(code.typed)!)
    await phone.engine.finishJoin('theirs')
    pc.link = { ...pc.link!, alone: Date.now() - 1 }
    pc.online = false
    await pc.reopen()
    pc.online = true
    expect(pc.link).not.toBeNull()
  })
  it('4c one lost look at the list must not delete the shared copy', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    pc.liveBlocked = true
    await pc.engine.start()
    const code = await pc.engine.makeCode()
    pc.engine.stop()
    const phone = new Device(origin, 'iPhone', null)
    await phone.engine.start()
    await phone.engine.join(readCode(code.typed)!)
    await phone.engine.finishJoin('theirs')
    await wait(100)
    pc.link = { ...pc.link!, alone: Date.now() - 1 }
    pc.tamper = (r, url) => (url.endsWith('/devices') ? null : r)
    await pc.reopen()
    await wait(300)
    expect(phone.view().status).not.toBe('gone')
  })
  it('4d closing the code window on a bad line, phone already in: the phone stays linked', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    pc.liveBlocked = true
    await pc.engine.start()
    pc.engine['pauses'].codePoll = 60_000
    const code = await pc.engine.makeCode()
    const phone = new Device(origin, 'iPhone', null)
    await phone.engine.start()
    await phone.engine.join(readCode(code.typed)!)
    await phone.engine.finishJoin('theirs')
    await wait(100)
    pc.tamper = (r, url) => (url.endsWith('/devices') ? null : r)
    await pc.engine.closeCode()
    await wait(300)
    expect(phone.view().status).not.toBe('gone')
  })
  it('4e an old note of another plan does not block a new link', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    await settled(pc, phone)
    phone.engine.stop()
    phone.base = { version: 40, state: fresh({ displayName: 'Old' }) }
    await phone.reopen()
    pc.do((s) => act.add(s, trip(day(TODAY, 60), day(TODAY, 62))))
    await settled(pc, phone)
    expect(phone.state!.plannedVacations).toHaveLength(1)
  })
})
