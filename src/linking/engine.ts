import { migrateState } from '../lib/migrate'
import { CURRENT_VERSION, validateImportedState } from '../lib/storage'
import { getNowInZone } from '../lib/timeUtils'
import type { AppState } from '../lib/types'
import { serverCalls, type Answer, type Net } from './client'
import { dayOf } from './ledger'
import { distance, hasOwnChanges, mergePlans, type Notice } from './merge'
import {
  Damaged, fromText, newCode, newScanKey, planKey, randomBytes, seal, slipKeys, toText, unseal, type Slip,
} from './secret'

type Bytes = Uint8Array<ArrayBuffer>

/** What this device remembers about its link. The key lives here and in the
 *  other devices, nowhere else. */
export type LinkRecord = {
  v: 1
  id: string
  root: string
  pass: string
  /** Nobody has joined yet; until then the copy is only there for the code. */
  alone?: number
}
/** The last plan both sides had.
 *  `ids`: the latest sends that plan went through.
 *  `sent`: sends of this device that got no answer. When one of them turns out
 *  to have arrived, that is the last common plan, not `state`; without this a
 *  device would take its own send for another device's change.
 *  `next`: a merge under way. Which of the two holds depends on whether the
 *  merged plan reached this device's storage. */
export type BaseRecord = {
  link: string
  version: number
  state: AppState
  ids: string[]
  sent?: { id: string; state: AppState }[]
  next?: { version: number; state: AppState; ids: string[]; from: AppState; merged: AppState }
}
export type SavedCopy = { id: string; at: number; from: string; state: AppState }

export type Store = {
  readLink(): LinkRecord | null
  writeLink(link: LinkRecord | null): void
  readBase(): Promise<BaseRecord | null>
  writeBase(base: BaseRecord | null): Promise<void>
  addCopy(copy: SavedCopy): Promise<void>
}

export type Planner = {
  /** The plan on screen, and whether that is also what is stored. */
  read(): { state: AppState | null; saved: boolean }
  /** Swap the plan, unless it changed meanwhile. True once it is stored. */
  replace(from: AppState | null, to: AppState): Promise<boolean>
}

export type Status =
  | 'off' | 'ok' | 'sending' | 'waiting' | 'resting' | 'wrong-date' | 'update' | 'too-large' | 'gone' | 'problem'
export type Device = { id: string; name: string; day: string; me: boolean }
export type OpenCode = { typed: string; link: string; until: number }
export type Offer = { from: string; theirs: AppState; mine: AppState | null; choose: boolean }
export type Problem = 'code' | 'unreachable' | 'resting' | 'too-large' | 'update' | 'same' | 'busy'
export class LinkProblem extends Error {
  readonly why: Problem
  constructor(why: Problem) {
    super(why)
    this.why = why
  }
}

export type View = { status: Status; linked: boolean; devices: Device[]; code: OpenCode | null; joined: Device | null }

const PAUSES = { settle: 1500, unsaved: 300, hidden: 30_000, poll: 60_000, keen: 10_000, keenFor: 120_000, codePoll: 5000, retry: [4000, 15_000, 60_000], liveAgain: 600_000 }
export type Pauses = typeof PAUSES
const TOO_FAR = 36 * 3_600_000
const FORMAT = 1

/** `ids`: this send and the latest before it. `cut`: written over a damaged
 *  copy, so what is missing from it was not deleted. */
type Sent = { f: number; state: Record<string, unknown>; ids: string[]; cut?: boolean }
type Received = { state: AppState; ids: string[]; cut: boolean }

const IDS_KEPT = 32
const UNANSWERED_KEPT = 3

/** The plan without what belongs to one screen. */
function toSend(state: AppState, ids: string[], cut = false): Sent {
  const rest = { ...state } as Record<string, unknown>
  for (const key of ['showTour', 'theme', 'savedAt']) delete rest[key]
  return { f: FORMAT, state: rest, ids, ...(cut ? { cut } : {}) }
}

/** Read a plan from another device. It opened with our key, so it is not
 *  damage; what this version can't make sense of comes from a newer one and is
 *  left alone. The limits keep a strange plan from freezing this device. */
function received(value: unknown): Received {
  const sent = value as Sent
  if (!(sent?.f <= FORMAT) || Number(sent.state?.version) > CURRENT_VERSION) throw new Error('newer')
  const state = { theme: 'dark', showTour: false, ...sent.state }
  if (!validateImportedState(state) || !reasonable(state)) throw new Error('newer')
  return { state: migrateState(state), ids: Array.isArray(sent.ids) ? sent.ids.filter((x) => typeof x === 'string') : [], cut: sent.cut === true }
}

function reasonable({ profile, plannedVacations, bankHoursLog }: AppState): boolean {
  const near = (iso: string | undefined) => iso === undefined || (iso >= '1950-01-01' && iso <= '2150-12-31')
  const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000
  return [profile.hireDate, profile.lastPaydayDate, profile.lastSyncDate].every(near) &&
    plannedVacations.length <= 5000 && (bankHoursLog ?? []).length <= 5000 &&
    plannedVacations.every((v) => near(v.startDate) && near(v.endDate) && days(v.startDate, v.endDate) <= 1100)
}

const isDemo = (s: AppState) => s.profile.displayName === 'Demo User'

export class LinkEngine {
  private calls: ReturnType<typeof serverCalls>
  private link: LinkRecord | null = null
  private key: CryptoKey | null = null
  private base: BaseRecord | null = null
  private inbox: { version: number; bytes: Bytes } | null = null
  private mustRead = false
  private sendAnyway = false
  private clock: number | null = null
  private running: Promise<unknown> = Promise.resolve()
  private timer: ReturnType<typeof setTimeout> | undefined
  private hideTimer: ReturnType<typeof setTimeout> | undefined
  private liveTimer: ReturnType<typeof setTimeout> | undefined
  private codeTimer: ReturnType<typeof setInterval> | undefined
  private stopLive: (() => void) | null = null
  private liveOk = false
  private liveBlockedAt = 0
  private fails = 0
  private pausedUntil = 0
  private active = false
  private visible = true
  private known = new Set<string>()
  private joining: { slip: Slip; pass: string } | null = null
  private offered: { link: LinkRecord; key: CryptoKey; version: number; ids: string[]; theirs: AppState; from: string } | null = null
  private listeners = new Set<() => void>()
  private net: Net
  private store: Store
  private planner: Planner
  private name: string
  private onNotices: (notices: Notice[]) => void
  private pauses: Pauses
  /** Without the open line, ask more often while somebody is busy with the plan. */
  private busyAt = 0
  view: View = { status: 'off', linked: false, devices: [], code: null, joined: null }

  constructor(o: { net: Net; store: Store; planner: Planner; name: string; onNotices?: (n: Notice[]) => void; pauses?: Partial<Pauses> }) {
    this.net = o.net
    this.calls = serverCalls(o.net)
    this.store = o.store
    this.planner = o.planner
    this.name = o.name
    this.onNotices = o.onNotices ?? (() => {})
    this.pauses = { ...PAUSES, ...o.pauses }
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }
  private show(change: Partial<View>) {
    this.view = { ...this.view, ...change }
    this.listeners.forEach((fn) => fn())
  }

  /** One thing at a time: a send never overlaps a merge. */
  private queue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.running.then(work, work)
    this.running = next.catch(() => {})
    return next
  }

  // ----- coming and going --------------------------------------------------

  /** This tab looks after the link from now on. */
  async start(): Promise<void> {
    if (this.active) return
    this.active = true
    await this.queue(async () => {
      await this.take(this.store.readLink())
      const { state } = this.planner.read()
      // A demo took this device's place and the planner closed half way.
      if (this.link && state && isDemo(state)) await this.leaveNow()
      else if (this.link?.alone) await this.checkAlone()
    })
    if (this.link) this.wake()
  }

  stop(): void {
    this.active = false
    this.hangUp()
    for (const t of [this.timer, this.hideTimer, this.liveTimer]) clearTimeout(t)
    clearInterval(this.codeTimer)
  }

  private async take(link: LinkRecord | null) {
    this.link = link
    this.key = link ? await planKey(fromText(link.root)) : null
    this.base = link ? await this.loadBase() : null
    this.show({ linked: !!link && !link.alone, status: link && !link.alone ? 'waiting' : 'off' })
  }

  private async loadBase(): Promise<BaseRecord | null> {
    const kept = await this.store.readBase().catch(() => null)
    if (!kept || kept.link !== this.link?.id) return null
    const { next, ...base } = kept
    const { state } = this.planner.read()
    if (!next || !state) return base
    const arrived = distance(next.merged, state) <= distance(next.from, state)
    return arrived ? { link: base.link, version: next.version, state: next.state, ids: next.ids } : base
  }

  private async setBase(base: Omit<BaseRecord, 'link'> | null) {
    this.base = base && this.link ? { ...base, link: this.link.id } : null
    if (this.active) await this.store.writeBase(this.base).catch(() => {})
  }

  setVisible(visible: boolean) {
    this.visible = visible
    clearTimeout(this.hideTimer)
    if (visible) this.wake()
    else {
      if (this.link) void this.sync()
      this.hideTimer = setTimeout(() => this.hangUp(), this.pauses.hidden)
    }
  }

  /** Signal is back, or the planner came to the front. */
  wake() {
    if (!this.active || !this.link) return
    this.fails = 0
    this.busyAt = Date.now()
    this.mustRead = !this.stopLive
    if (this.visible) this.callLive()
    if (!this.stopLive) this.soon(0)
  }

  /** The plan on screen changed. */
  changed() {
    this.busyAt = Date.now()
    if (this.active && this.link) this.soon(this.pauses.settle)
  }

  private soon(ms: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.sync(), ms)
  }

  // ----- hearing the other devices -----------------------------------------

  private callLive() {
    if (this.stopLive || !this.link || Date.now() < this.pausedUntil) return
    if (Date.now() - this.liveBlockedAt < this.pauses.liveAgain) return
    const { id, pass } = this.link
    this.liveOk = false
    this.stopLive = this.calls.listen(id, pass, this.base?.version ?? 0, {
      hello: (now, version) => {
        this.liveOk = true
        this.clock = now - Date.now()
        this.mustRead = false
        // Its plan follows by itself when it differs.
        if (version === (this.base?.version ?? 0)) this.soon(0)
        void this.loadDevices()
      },
      plan: (version, bytes) => {
        if (!this.inbox || version > this.inbox.version) this.inbox = { version, bytes }
        this.soon(0)
      },
      devices: () => void this.loadDevices(),
      end: (gone, everOpen) => {
        this.stopLive = null
        this.liveOk = false
        this.mustRead = true
        if (!this.active || !this.visible) return
        if (gone) return void this.sync()
        if (!everOpen) {
          // Some networks block it. Asking now and then does the same job.
          this.liveBlockedAt = Date.now()
          void this.loadDevices()
          return this.soon(0)
        }
        clearTimeout(this.liveTimer)
        this.liveTimer = setTimeout(() => this.wake(), this.pauses.retry[0])
      },
    })
  }

  private hangUp() {
    this.stopLive?.()
    this.stopLive = null
    this.liveOk = false
    this.mustRead = true
  }

  // ----- keeping up --------------------------------------------------------

  sync(): Promise<void> {
    return this.queue(async () => {
      if (!this.active || !this.link || this.link.alone || Date.now() < this.pausedUntil) return
      try {
        for (let round = 0; round < 6; round++) {
          const more = await this.step()
          if (!more || !this.active || !this.link) break
        }
      } catch {
        // Nothing is lost: this device keeps its plan and the copy keeps its own.
        this.show({ status: 'problem' })
      }
      if (this.active && this.link && this.visible && !this.liveOk && !this.stopLive && this.view.status === 'ok') {
        this.mustRead = true
        const { poll, keen, keenFor } = this.pauses
        this.soon(Date.now() - this.busyAt < keenFor ? Math.min(keen, poll) : poll)
      }
    })
  }

  /** One merge or one send. True when there may be more to do. */
  private async step(): Promise<boolean> {
    const link = this.link!
    const kept = this.store.readLink()
    if (kept?.id !== link.id || kept.pass !== link.pass) {
      // Ended or replaced elsewhere on this device (another tab).
      this.drop(false)
      return false
    }
    if (this.mustRead) {
      const got = await this.calls.read(link.id, link.pass, this.base?.version ?? 0)
      if (!got.ok) return this.failed(got)
      this.clock = got.now - Date.now()
      this.mustRead = false
      if (got.bytes) {
        this.inbox = { version: got.version, bytes: got.bytes }
        this.busyAt = Date.now()
      }
    }
    const { state: here, saved } = this.planner.read()
    if (here && isDemo(here)) return false
    if (!here && !this.inbox && this.base) {
      // This browser lost the plan but not the link: get it back.
      this.base = null
      this.mustRead = true
      return true
    }
    if (!saved) {
      this.soon(this.pauses.unsaved)
      return false
    }
    if (this.clock !== null && Math.abs(this.clock) > TOO_FAR) {
      this.show({ status: 'wrong-date' })
      return false
    }

    const news = this.inbox
    if (news && news.version > (this.base?.version ?? 0)) {
      const got = await this.open(news)
      if (got === 'newer') {
        this.show({ status: 'update' })
        return false
      }
      if (!here) {
        if (!got) return false
        if (!(await this.planner.replace(null, got.state))) return true
        await this.setBase({ version: news.version, state: got.state, ids: got.ids })
      } else if (got) {
        const landed = this.base?.sent?.filter((x) => got.ids.includes(x.id)).at(-1)
        const base = got.cut ? null : landed?.state ?? this.base?.state ?? null
        const merged = mergePlans({ base, here, there: got.state, maxDay: this.maxDay(here) })
        const next = { version: news.version, state: got.state, ids: got.ids }
        if (this.base) await this.setBase({ ...this.base, next: { ...next, from: here, merged: merged.state } })
        if (!(await this.planner.replace(here, merged.state))) return true
        await this.setBase(next)
        if (merged.notices.length) this.onNotices(merged.notices)
      } else {
        // Damaged on the server. This device's plan is whole, so it goes over it.
        await this.setBase({ version: news.version, state: here, ids: this.base?.ids ?? [] })
        this.sendAnyway = true
      }
      this.inbox = null
      return true
    }
    this.inbox = null
    if (!here) return false
    const maxDay = this.maxDay(here)
    if (!this.base) {
      this.mustRead = true
      return true
    }

    if (dayOf(here) > maxDay) {
      const healed = mergePlans({ base: this.base.state, here, there: this.base.state, maxDay })
      if (dayOf(healed.state) < dayOf(here)) return this.planner.replace(here, healed.state)
    }

    if (!this.sendAnyway && !hasOwnChanges(this.base.state, here)) {
      this.fails = 0
      this.show({ status: 'ok' })
      return false
    }
    this.show({ status: 'sending' })
    const version = this.base.version + 1
    const id = toText(randomBytes(9))
    const ids = [...this.base.ids, id].slice(-IDS_KEPT)
    const body = await seal(this.key!, `${link.id}|${version}`, toSend(here, ids, this.sendAnyway))
    // Noted before it goes: the answer may never come back.
    await this.setBase({ ...this.base, sent: [...(this.base.sent ?? []), { id, state: here }].slice(-UNANSWERED_KEPT) })
    const sent = await this.calls.write(link.id, link.pass, version, body)
    if (sent.ok) {
      this.clock = sent.now - Date.now()
      this.sendAnyway = false
      await this.setBase({ version, state: here, ids })
      return true
    }
    if (sent.why === 'changed') {
      this.mustRead = true
      return true
    }
    return this.failed(sent)
  }

  private maxDay(state: AppState): string {
    const now = Date.now() + (this.clock ?? 0) + 86_400_000
    return getNowInZone(state.profile.timezone || 'America/New_York', new Date(now)).isoDate
  }

  private async open(news: { version: number; bytes: Bytes }): Promise<Received | 'newer' | null> {
    try {
      return received(await unseal(this.key!, `${this.link!.id}|${news.version}`, news.bytes))
    } catch (e) {
      return e instanceof Damaged ? null : 'newer'
    }
  }

  private failed(answer: Extract<Answer, { ok: false }>): false {
    if (answer.why === 'gone') {
      const quiet = !!this.link?.alone
      void this.forget()
      this.show({ status: quiet ? 'off' : 'gone' })
      return false
    }
    if (answer.why === 'too-large') {
      this.show({ status: 'too-large' })
      return false
    }
    if (answer.why === 'resting' || answer.why === 'limit') {
      const wait = Math.min(Math.max(answer.wait, 60), 3600) * 1000 * (1 + Math.random() / 4)
      this.pausedUntil = Date.now() + wait
      this.show({ status: 'resting' })
      if (this.visible) this.soon(wait + 1000)
      return false
    }
    this.show({ status: 'waiting' })
    if (this.visible) this.soon(this.pauses.retry[Math.min(this.fails++, this.pauses.retry.length - 1)])
    return false
  }

  // ----- linking -----------------------------------------------------------

  /** Open a code for another device. The first one also makes the copy. */
  makeCode(): Promise<OpenCode> {
    return this.queue(async () => {
      if (!this.active) throw new LinkProblem('busy')
      if (!this.link) {
        const { state } = this.planner.read()
        if (!state || isDemo(state)) throw new LinkProblem('busy')
        const link: LinkRecord = { v: 1, id: toText(randomBytes(16)), root: toText(randomBytes(32)), pass: toText(randomBytes(32)), alone: Date.now() }
        const key = await planKey(fromText(link.root))
        const first = toText(randomBytes(9))
        this.must(await this.calls.write(link.id, link.pass, 1, await seal(key, `${link.id}|1`, toSend(state, [first]))))
        this.store.writeLink(link)
        this.link = link
        this.key = key
        await this.setBase({ version: 1, state, ids: [first] })
        await this.sayName()
      }
      const { id, root, pass } = this.link
      const typed = newCode()
      const scan = newScanKey()
      const slips = []
      for (const slip of [{ kind: 'scanned', secret: scan }, { kind: 'typed', secret: typed }] as const) {
        const { place, key } = await slipKeys(slip)
        slips.push({ place, note: toText(await seal(key, `slip|${place}`, { v: 1, id, root, from: this.name }, 256)) })
      }
      const opened = await this.calls.openSlip(id, pass, slips)
      if (!opened.ok && opened.why === 'gone') await this.forget()
      if (!opened.ok) throw this.problem(opened)
      const until = Date.now() + Number(opened.body.until) - opened.now
      const code = { typed, link: `${this.net.origin}/#link=${scan}`, until }
      if (this.link.alone) {
        this.link = { ...this.link, alone: until }
        this.store.writeLink(this.link)
      }
      await this.loadDevices()
      this.known = new Set(this.view.devices.map((d) => d.id))
      this.show({ code, joined: null })
      if (this.visible) this.callLive()
      clearInterval(this.codeTimer)
      this.codeTimer = setInterval(() => {
        if (Date.now() > until || !this.view.code) clearInterval(this.codeTimer)
        else if (!this.liveOk) void this.loadDevices()
      }, this.pauses.codePoll)
      return code
    })
  }

  /** The code's window was closed. A copy nobody joined goes at once. */
  closeCode(): Promise<void> {
    clearInterval(this.codeTimer)
    return this.queue(async () => {
      // Read here: it may still have been on its way when the window closed.
      const had = this.view.code
      this.show({ code: null, joined: null })
      if (!this.link || !had) return
      if (this.link.alone) {
        // Only when the list really says so: somebody may just have joined.
        if (!(await this.loadDevicesNow()) || !this.link?.alone) return
        await this.calls.remove(this.link.id, this.link.pass)
        await this.forget()
        this.show({ status: 'off' })
      } else if (Date.now() < had.until) await this.calls.closeSlip(this.link.id, this.link.pass)
    })
  }

  private async checkAlone() {
    if (!(await this.loadDevicesNow()) || !this.link?.alone || Date.now() < this.link.alone) return
    await this.calls.remove(this.link.id, this.link.pass)
    await this.forget()
  }

  private problem({ why }: Extract<Answer, { ok: false }>): LinkProblem {
    return new LinkProblem(why === 'too-large' ? 'too-large' : why === 'resting' || why === 'limit' ? 'resting' : 'unreachable')
  }

  private must(answer: Answer): void {
    if (!answer.ok) throw this.problem(answer)
  }

  private async sayName(link = this.link, key = this.key) {
    if (link && key) await this.calls.label(link.id, link.pass, await seal(key, `name|${link.id}`, this.name, 64))
  }

  async loadDevices(): Promise<void> {
    await this.loadDevicesNow()
  }

  /** True when the server gave the list. */
  private async loadDevicesNow(): Promise<boolean> {
    const link = this.link
    const key = this.key
    if (!link || !key) return false
    const got = await this.calls.devices(link.id, link.pass)
    if (!got.ok) {
      if (got.why === 'gone' && this.link === link) this.failed(got)
      return false
    }
    const list = got.body.devices as { id: string; label: string | null; day: string; me: boolean; ready: boolean }[]
    const devices: Device[] = []
    const mine = list.find((d) => d.me)
    if (mine && !mine.label) void this.sayName(link, key)
    for (const d of list) {
      // Took a code but has not decided yet.
      if (!d.ready && !d.me) continue
      let name = ''
      try {
        if (d.label) name = String(await unseal(key, `name|${link.id}`, fromText(d.label)))
      } catch { /* shown as a new device */ }
      devices.push({ id: d.id, day: d.day, me: d.me, name })
    }
    if (this.link?.id !== link.id) return false
    if (this.link.alone && devices.length > 1) {
      const rest = { ...this.link }
      delete rest.alone
      this.link = rest
      this.store.writeLink(rest)
      this.show({ linked: true, status: 'ok' })
      this.soon(0)
    }
    const fresh = this.view.code ? devices.find((d) => !d.me && !this.known.has(d.id)) : undefined
    this.show({ devices, ...(fresh ? { joined: fresh } : {}) })
    return true
  }

  /** Use a code from another device. Nothing on this device changes until
   *  `finishJoin`. */
  join(slip: Slip): Promise<Offer> {
    return this.queue(async () => {
      if (!this.active) throw new LinkProblem('busy')
      // The same pass again when the answer got lost on the way: the code
      // stays good for this device.
      if (this.joining?.slip.secret !== slip.secret) this.joining = { slip, pass: toText(randomBytes(32)) }
      const { pass } = this.joining
      const { place, key: slipKey } = await slipKeys(slip)
      const claimed = await this.calls.claim(place, pass)
      if (!claimed.ok) {
        if (claimed.why === 'gone') throw new LinkProblem('code')
        this.must(claimed)
        throw new LinkProblem('unreachable')
      }
      let note: { id: string; root: string; from: string }
      try {
        note = (await unseal(slipKey, `slip|${place}`, fromText(String(claimed.body.note)))) as typeof note
      } catch {
        throw new LinkProblem('code')
      }
      const link: LinkRecord = { v: 1, id: note.id, root: note.root, pass }
      const key = await planKey(fromText(note.root))
      if (this.link?.id === note.id) {
        await this.leaveWith(link)
        throw new LinkProblem('same')
      }
      const got = await this.calls.read(link.id, pass, 0)
      this.must(got)
      if (!got.ok || !got.bytes) throw new LinkProblem('unreachable')
      let theirs: Received
      try {
        theirs = received(await unseal(key, `${link.id}|${got.version}`, got.bytes))
      } catch (e) {
        await this.leaveWith(link)
        throw new LinkProblem(e instanceof Damaged ? 'code' : 'update')
      }
      this.clock = got.now - Date.now()
      this.offered = { link, key, version: got.version, ids: theirs.ids, theirs: theirs.state, from: note.from }
      const { state } = this.planner.read()
      const mine = state && !isDemo(state) ? state : null
      return { from: note.from, theirs: theirs.state, mine, choose: !!mine && hasOwnChangesOrOther(theirs.state, mine) }
    })
  }

  /** `theirs`: this device shows the plan from the other. `mine`: the other
   *  gets this one. The plan not chosen is kept as a copy on this device. */
  finishJoin(choice: 'theirs' | 'mine'): Promise<void> {
    return this.queue(async () => {
      const offer = this.offered
      if (!offer) throw new LinkProblem('code')
      if (!this.active) throw new LinkProblem('busy')
      const { state: here } = this.planner.read()
      const mine = here && !isDemo(here) ? here : null
      const differs = !!mine && hasOwnChangesOrOther(offer.theirs, mine)
      if (differs) {
        const other = choice === 'theirs' ? mine : offer.theirs
        await this.store.addCopy({ id: toText(randomBytes(6)), at: Date.now(), from: choice === 'theirs' ? '' : offer.from, state: other })
      }
      // The old link goes first. Closed half way, this device is unlinked;
      // the other way round its new plan would go out over the old link.
      const old = this.link
      this.hangUp()
      this.store.writeLink(null)
      if (choice === 'theirs' || !mine) {
        const next = { ...offer.theirs, showTour: false }
        if (!(await this.planner.replace(here, next))) {
          if (old) this.store.writeLink(old)
          throw new LinkProblem('busy')
        }
      }
      this.link = offer.link
      this.key = offer.key
      this.offered = null
      this.joining = null
      this.inbox = null
      await this.setBase({ version: offer.version, state: offer.theirs, ids: offer.ids })
      this.store.writeLink(offer.link)
      if (old) await this.leaveWith(old)
      this.show({ linked: true, status: 'ok' })
      await this.sayName()
      void this.loadDevices()
      this.mustRead = true
      if (this.visible) this.callLive()
      this.soon(0)
    })
  }

  /** "Not now": hand the pass back, so no unknown device stays on the list. */
  dropJoin(): Promise<void> {
    return this.queue(async () => {
      const offer = this.offered
      this.offered = null
      this.joining = null
      if (offer) await this.leaveWith(offer.link)
    })
  }

  private async leaveWith(link: LinkRecord) {
    const got = await this.calls.devices(link.id, link.pass)
    const me = got.ok ? (got.body.devices as { id: string; me: boolean }[]).find((d) => d.me) : undefined
    if (me) await this.calls.unlink(link.id, link.pass, me.id)
  }

  unlink(device: Device): Promise<void> {
    return this.queue(async () => {
      if (!this.link) return
      this.must(await this.calls.unlink(this.link.id, this.link.pass, device.id))
      if (device.me) {
        await this.forget()
        this.show({ status: 'off' })
      } else {
        if (this.view.joined?.id === device.id) this.show({ joined: null })
        await this.loadDevicesNow()
      }
    })
  }

  /** Stop for every device and take the copy off the server. */
  stopLinking(): Promise<void> {
    return this.queue(async () => {
      if (!this.link) return
      const done = await this.calls.remove(this.link.id, this.link.pass)
      if (!done.ok && done.why !== 'gone') this.must(done)
      await this.forget()
      this.show({ status: 'off' })
    })
  }

  /** The plan on this device was cleared, or a demo took its place: that must
   *  not reach the others. Forgotten at once; told to the server after. */
  cleared(): Promise<void> {
    const link = this.link
    if (!link) return Promise.resolve()
    this.drop()
    return this.queue(async () => {
      await this.setBase(null)
      await this.leaveWith(link)
    })
  }

  private async leaveNow() {
    const link = this.link!
    await this.forget()
    this.show({ status: 'off' })
    await this.leaveWith(link)
  }

  seenGone() {
    if (this.view.status === 'gone') this.show({ status: 'off' })
  }

  private async forget() {
    this.drop()
    await this.setBase(null)
  }

  private drop(alsoStored = true) {
    this.hangUp()
    clearInterval(this.codeTimer)
    this.link = null
    this.key = null
    this.base = null
    this.inbox = null
    this.sendAnyway = false
    if (this.active && alsoStored) this.store.writeLink(null)
    this.show({ status: 'off', linked: false, devices: [], code: null, joined: null })
  }
}

function hasOwnChangesOrOther(a: AppState, b: AppState): boolean {
  if (a.profile.hireDate !== b.profile.hireDate || a.profile.displayName !== b.profile.displayName) return true
  return hasOwnChanges(a, b)
}
