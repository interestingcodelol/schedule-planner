/**
 * The linking server: keeps one unreadable copy per linked plan and hands it
 * to the devices that hold a pass for it. It never sees a key, a name, a date
 * or an hour, and writes no logs. Nothing here can cost money by itself: every
 * count below has a cap, and past it the answer is no.
 *
 * Plan   one per linked plan: the locked copy, its version, the passes (hashed),
 *        the open code. Deletes itself.
 * Slip   one per code: says which plan a code belongs to, for ten minutes.
 * Gate   one in all: counts the day's calls and new plans.
 */
import { DurableObject } from 'cloudflare:workers'

const LIMITS = {
  planBytes: 256 * 1024,
  slipBytes: 1024,
  labelBytes: 256,
  devices: 8,
  writesPerDay: 300,
  callsPerPlanPerDay: 2000,
  slipsPerDay: 30,
  newPlansPerDay: 200,
  newPlansPerDayFromOnePlace: 20,
  plans: 5000,
  /** The account's free calls are shared with other sites. Linking stops for
   *  the day long before it could use up their share. */
  callsPerDay: 15000,
  callsPerDayFromOnePlace: 3000,
}
const MINUTE = 60_000
const DAY = 86_400_000
const SLIP_LIFE = 10 * MINUTE
/** A plan nobody else ever joined goes this long after its last code ended. */
const UNSHARED_LIFE = 5 * MINUTE
const UNUSED_LIFE = 365 * DAY

const ID = '[A-Za-z0-9_-]{22}'
const PLAN = new RegExp(`^/link/plans/(${ID})(/live|/slip|/devices(?:/([a-z0-9]{12}))?)?$`)
const CLAIM = new RegExp(`^/link/claim/(${ID})$`)
const PASS = /^[A-Za-z0-9_-]{43}$/

const today = () => new Date().toISOString().slice(0, 10)
const HEADERS = { 'x-linking': '1', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' }
const answer = (status, body, extra = {}) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status, headers: { ...HEADERS, 'x-now': String(Date.now()), ...(body === null ? {} : { 'content-type': 'application/json' }), ...extra },
  })
/** Unknown plan, wrong pass, used code: one answer, so guessing teaches nothing. */
const gone = () => answer(404, { error: 'gone' })
const full = (error, retry) => answer(429, { error }, retry ? { 'retry-after': String(retry) } : {})
const untilMidnight = () => Math.ceil((DAY - (Date.now() % DAY)) / 1000)
const resting = () => answer(503, { error: 'resting' }, { 'retry-after': String(untilMidnight()) })

async function hash(text) {
  const sum = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(sum), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Where a call comes from, for the day's counts only. One home has one IPv4
 *  address, or a whole IPv6 block of which the first half names the home. */
function placeOf(request) {
  const ip = request.headers.get('cf-connecting-ip') ?? ''
  if (!ip.includes(':') || ip.includes('.')) return ip
  const [head, tail] = ip.split('::')
  const parts = head ? head.split(':') : []
  if (tail !== undefined) while (parts.length < 4 && parts.length + (tail ? tail.split(':').length : 0) < 8) parts.push('0')
  return parts.slice(0, 4).map((x) => parseInt(x || '0', 16).toString(16)).join(':')
}

function passOf(request) {
  const header = request.headers.get('authorization') ?? ''
  const live = (request.headers.get('sec-websocket-protocol') ?? '').split(',').map((s) => s.trim())
  const pass = header.startsWith('Bearer ') ? header.slice(7) : (live.find((s) => s.startsWith('pass.')) ?? '').slice(5)
  return PASS.test(pass) ? pass : null
}

/** The whole body or nothing: a cut-off send never replaces a good copy. */
async function wholeBody(request, limit) {
  const said = Number(request.headers.get('content-length') ?? NaN)
  if (!(said > 0)) return { error: answer(411, { error: 'length' }) }
  if (said > limit) return { error: answer(413, { error: 'too-large' }) }
  const bytes = new Uint8Array(await request.arrayBuffer())
  const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const hex = Array.from(sum.subarray(0, 16), (b) => b.toString(16).padStart(2, '0')).join('')
  if (bytes.length !== said || request.headers.get('x-sum') !== hex) return { error: answer(400, { error: 'incomplete' }) }
  return { bytes }
}

let closedOn = ''

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/link/')) return new Response('Not found', { status: 404 })
    if (env.LINKING === 'off' || closedOn === today()) return resting()
    const plan = PLAN.exec(url.pathname)
    const claim = CLAIM.exec(url.pathname)
    const pass = passOf(request)
    if ((!plan && !claim) || !pass) return gone()
    // Another site's page can't add our pass, but say no early all the same.
    const origin = request.headers.get('origin')
    if (origin && origin !== url.origin) return gone()

    const place = placeOf(request)
    const go = await env.GATE.get(env.GATE.idFromName('gate')).call(place)
    if (go === 'closed') {
      closedOn = today()
      return resting()
    }
    if (go === 'place') return full('calls', untilMidnight())
    const owner = await hash(pass)
    try {
      if (claim) return request.method === 'POST' ? await claimSlip(env, claim[1], owner) : gone()
      const id = plan[1]
      const stub = env.PLAN.get(env.PLAN.idFromName(id))
      const part = plan[2] ?? ''
      const method = request.method
      if (part === '/live') {
        if (request.headers.get('upgrade') !== 'websocket') return gone()
        const inner = new Headers({ upgrade: 'websocket', 'x-owner': owner, 'x-have': url.searchParams.get('have') ?? '0' })
        return await stub.fetch('https://plan/live', { headers: inner })
      }
      if (part === '' && method === 'GET') return read(await stub.read(owner, Number(url.searchParams.get('have') ?? 0)))
      if (part === '' && method === 'DELETE') return reply(await stub.remove(owner))
      if (part === '' && method === 'PUT') {
        const version = Number(request.headers.get('x-version'))
        if (!Number.isSafeInteger(version) || version < 1) return answer(400, { error: 'version' })
        const body = await wholeBody(request, LIMITS.planBytes)
        if (body.error) return body.error
        return reply(await stub.write(id, owner, version, body.bytes, place))
      }
      if (part === '/slip' && method === 'POST') {
        const body = await wholeBody(request, LIMITS.slipBytes * 3)
        if (body.error) return body.error
        const slips = readSlips(body.bytes)
        return slips ? await openSlips(env, stub, id, owner, slips) : answer(400, { error: 'slip' })
      }
      if (part === '/slip' && method === 'DELETE') return reply(await stub.closeSlip(owner))
      if (part === '/devices' && method === 'GET') return reply(await stub.devices(owner))
      if (part === '/devices' && method === 'PUT') {
        const body = await wholeBody(request, LIMITS.labelBytes)
        return body.error ?? reply(await stub.label(owner, body.bytes))
      }
      if (plan[3] && method === 'DELETE') return reply(await stub.unlink(owner, plan[3]))
      return gone()
    } catch {
      // Over a platform limit, or a restart mid-way: nothing was half done.
      return answer(503, { error: 'busy' }, { 'retry-after': '60' })
    }
  },
}

const reply = (r) => (r.status === 404 ? gone() : r.status === 429 ? full(r.error, r.retry) : answer(r.status, r.body ?? {}))
function read(r) {
  if (r.status !== 200) return reply(r)
  const headers = { ...HEADERS, 'x-now': String(Date.now()), 'x-version': String(r.version) }
  return r.blob ? new Response(r.blob, { headers: { ...headers, 'content-type': 'application/octet-stream' } }) : new Response(null, { status: 204, headers })
}

function readSlips(bytes) {
  try {
    const list = JSON.parse(new TextDecoder().decode(bytes))
    const ok = Array.isArray(list) && list.length >= 1 && list.length <= 2 && list.every((s) =>
      new RegExp(`^${ID}$`).test(s?.place) && typeof s.note === 'string' && s.note.length <= LIMITS.slipBytes && /^[A-Za-z0-9_-]+$/.test(s.note))
    return ok && new Set(list.map((s) => s.place)).size === list.length ? list : null
  } catch {
    return null
  }
}

async function openSlips(env, stub, id, owner, slips) {
  const until = Date.now() + SLIP_LIFE
  const opened = await stub.openSlip(owner, slips, until)
  if (opened.status !== 200) return reply(opened)
  for (const { place } of slips) {
    if (!(await env.SLIP.get(env.SLIP.idFromName(place)).put(id, until))) return answer(409, { error: 'slip' })
  }
  return answer(200, { until })
}

async function claimSlip(env, place, owner) {
  const id = await env.SLIP.get(env.SLIP.idFromName(place)).plan()
  if (!id) return gone()
  return reply(await env.PLAN.get(env.PLAN.idFromName(id)).claim(place, owner))
}

export class Slip extends DurableObject {
  async put(plan, until) {
    const now = await this.ctx.storage.get('slip')
    if (now && now.until > Date.now() && now.plan !== plan) return false
    await this.ctx.storage.put('slip', { plan, until })
    await this.ctx.storage.setAlarm(until)
    return true
  }
  async plan() {
    const slip = await this.ctx.storage.get('slip')
    return slip && slip.until > Date.now() ? slip.plan : null
  }
  async alarm() {
    await this.ctx.storage.deleteAll()
  }
}

export class Gate extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.places = new Map()
    this.callers = new Map()
    this.unsaved = 0
    ctx.blockConcurrencyWhile(async () => {
      this.count = (await ctx.storage.get('count')) ?? { day: today(), calls: 0, made: 0, plans: 0 }
    })
  }
  turn() {
    if (this.count.day === today()) return
    this.count = { ...this.count, day: today(), calls: 0, made: 0 }
    this.places.clear()
    this.callers.clear()
  }
  /** Saved every 20 calls: a restart forgets at most those. */
  async call(place) {
    this.turn()
    if (this.count.calls >= LIMITS.callsPerDay) return 'closed'
    const from = this.callers.get(place) ?? 0
    if (from >= LIMITS.callsPerDayFromOnePlace) return 'place'
    this.callers.set(place, from + 1)
    this.count.calls++
    if (++this.unsaved >= 20) await this.save()
    return 'ok'
  }
  async save() {
    this.unsaved = 0
    await this.ctx.storage.put('count', this.count)
  }
  /** `place` is only held in memory, for the day. */
  async makeRoom(place) {
    this.turn()
    const from = this.places.get(place) ?? 0
    if (this.count.made >= LIMITS.newPlansPerDay || this.count.plans >= LIMITS.plans || from >= LIMITS.newPlansPerDayFromOnePlace) return false
    this.places.set(place, from + 1)
    this.count.made++
    this.count.plans++
    await this.save()
    return true
  }
  async giveBack() {
    this.count.plans = Math.max(0, this.count.plans - 1)
    await this.save()
  }
}

export class Plan extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
    this.calls = { day: today(), n: 0 }
    ctx.blockConcurrencyWhile(async () => {
      // { version, shared, used, writes: {day, n}, slips: {day, n}, devices: [{id, owner, label, day}], slip }
      this.meta = (await ctx.storage.get('meta')) ?? null
    })
  }

  gate() {
    return this.env.GATE.get(this.env.GATE.idFromName('gate'))
  }

  /** A device that showed it really joined: from now on the copy stays. A
   *  phone that took a code but said "not now" never gets here. */
  async arrived(me) {
    if (me.ready) return
    me.ready = true
    if (this.meta.devices.filter((d) => d.ready).length > 1) this.meta.shared = true
    await this.keep()
    this.tellDevices()
  }

  /** The device behind a pass, or null. Notes the day it was last here. */
  async device(owner) {
    const found = this.meta?.devices.find((d) => d.owner === owner)
    if (!found) return null
    const day = today()
    if (this.calls.day !== day) this.calls = { day, n: 0 }
    if (++this.calls.n > LIMITS.callsPerPlanPerDay) return 'full'
    if (found.day !== day) {
      found.day = day
      await this.keep()
    }
    return found
  }

  async keep() {
    this.meta.used = Date.now()
    await this.ctx.storage.put('meta', this.meta)
    await this.wake()
  }

  /** The next moment something has to go: the open code, or the whole plan. */
  wake() {
    return this.ctx.storage.setAlarm(Math.min(this.ends(), this.meta.slip?.until ?? Infinity))
  }

  ends() {
    if (this.meta.shared) return this.meta.used + UNUSED_LIFE
    return Math.max(this.meta.used, this.meta.slip?.until ?? this.meta.lastSlip ?? 0) + UNSHARED_LIFE
  }

  async alarm() {
    if (!this.meta) return this.ctx.storage.deleteAll()
    if (Date.now() >= this.ends()) return this.wipe()
    if (this.meta.slip && this.meta.slip.until <= Date.now()) {
      this.meta.lastSlip = this.meta.slip.until
      this.meta.slip = null
      await this.ctx.storage.put('meta', this.meta)
    }
    await this.wake()
  }

  async wipe() {
    this.hangUp()
    this.meta = null
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
    await this.gate().giveBack()
  }

  async read(owner, have) {
    const me = await this.device(owner)
    if (!me) return { status: 404 }
    if (me === 'full') return { status: 429, error: 'calls', retry: untilMidnight() }
    const { version } = this.meta
    return { status: 200, version, blob: version === have ? null : await this.ctx.storage.get('blob') }
  }

  async write(id, owner, version, bytes, place) {
    if (!this.meta) {
      if (version !== 1) return { status: 404 }
      if (!(await this.gate().makeRoom(place))) return { status: 429, error: 'plans', retry: untilMidnight() }
      if (this.meta) {
        await this.gate().giveBack()
        return { status: 404 }
      }
      this.meta = { id, version: 1, shared: false, used: 0, writes: { day: today(), n: 1 }, slips: { day: today(), n: 0 }, devices: [{ ...this.newDevice(owner), ready: true }], slip: null }
      this.ctx.storage.put('blob', bytes)
      await this.keep()
      return { status: 200, body: { version: 1 } }
    }
    const me = await this.device(owner)
    if (!me) return { status: 404 }
    if (me === 'full') return { status: 429, error: 'calls', retry: untilMidnight() }
    if (version !== this.meta.version + 1) return { status: 409, body: { error: 'version', version: this.meta.version } }
    const day = today()
    const n = this.meta.writes.day === day ? this.meta.writes.n : 0
    if (n >= LIMITS.writesPerDay) return { status: 429, error: 'writes', retry: untilMidnight() }
    this.meta.writes = { day, n: n + 1 }
    this.meta.version = version
    // One turn, no waiting in between: both are stored or neither.
    this.ctx.storage.put('blob', bytes)
    await this.keep()
    await this.arrived(me)
    const frame = this.frame(bytes)
    for (const ws of this.ctx.getWebSockets()) {
      if (this.ctx.getTags(ws)[0] !== me.id) try { ws.send(frame) } catch { /* it will ask at its next opening */ }
    }
    return { status: 200, body: { version } }
  }

  frame(bytes) {
    const out = new Uint8Array(8 + bytes.length)
    new DataView(out.buffer).setFloat64(0, this.meta.version)
    out.set(bytes, 8)
    return out
  }

  newDevice(owner) {
    return { id: crypto.randomUUID().replaceAll('-', '').slice(0, 12), owner, label: null, day: today() }
  }

  async openSlip(owner, slips, until) {
    const me = await this.device(owner)
    if (!me) return { status: 404 }
    const day = today()
    const n = this.meta.slips.day === day ? this.meta.slips.n : 0
    if (me === 'full' || n >= LIMITS.slipsPerDay) return { status: 429, error: 'slips', retry: untilMidnight() }
    if (this.meta.devices.length >= LIMITS.devices) return { status: 429, error: 'devices' }
    this.meta.slips = { day, n: n + 1 }
    this.meta.slip = { until, notes: Object.fromEntries(slips.map((s) => [s.place, s.note])), taken: null }
    await this.keep()
    return { status: 200 }
  }

  async closeSlip(owner) {
    if (!(await this.device(owner))) return { status: 404 }
    if (this.meta.slip) {
      this.meta.slip = null
      await this.keep()
    }
    return { status: 200 }
  }

  /** The first pass to come with the code gets in; the code is dead for every
   *  other. The same pass may ask again, for when the answer got lost. */
  async claim(place, owner) {
    const slip = this.meta?.slip
    const note = slip && Object.hasOwn(slip.notes, place) ? slip.notes[place] : null
    if (!note || slip.until <= Date.now() || (slip.taken && slip.taken !== owner)) return { status: 404 }
    if (!this.meta.devices.some((d) => d.owner === owner)) {
      if (slip.taken || this.meta.devices.length >= LIMITS.devices) return { status: 404 }
      this.meta.devices.push(this.newDevice(owner))
    }
    slip.taken = owner
    await this.keep()
    this.tellDevices()
    return { status: 200, body: { note } }
  }

  /** Said in words too: a closing line can take its time to arrive. */
  hangUp(device) {
    for (const ws of this.ctx.getWebSockets(device)) try {
      ws.send('gone')
      ws.close(4404, 'gone')
    } catch { /* closed */ }
  }

  tellDevices() {
    for (const ws of this.ctx.getWebSockets()) try { ws.send('devices') } catch { /* closed */ }
  }

  async devices(owner) {
    const me = await this.device(owner)
    if (!me) return { status: 404 }
    if (me === 'full') return { status: 429, error: 'calls', retry: untilMidnight() }
    return { status: 200, body: { devices: this.meta.devices.map((d) => ({ id: d.id, label: d.label, day: d.day, me: d === me, ready: !!d.ready })) } }
  }

  async label(owner, bytes) {
    const me = await this.device(owner)
    if (!me) return { status: 404 }
    if (me === 'full') return { status: 429, error: 'calls', retry: untilMidnight() }
    me.label = btoa(String.fromCharCode(...bytes))
    await this.keep()
    await this.arrived(me)
    this.tellDevices()
    return { status: 200 }
  }

  async unlink(owner, id) {
    const me = await this.device(owner)
    const target = me && this.meta.devices.find((d) => d.id === id)
    if (!target) return { status: 404 }
    this.meta.devices = this.meta.devices.filter((d) => d !== target)
    this.hangUp(id)
    // A code it may have seen is worth nothing now.
    this.meta.slip = null
    if (this.meta.devices.length === 0) await this.wipe()
    else {
      await this.keep()
      this.tellDevices()
    }
    return { status: 200 }
  }

  async remove(owner) {
    if (!(await this.device(owner))) return { status: 404 }
    await this.wipe()
    return { status: 200 }
  }

  async fetch(request) {
    const me = await this.device(request.headers.get('x-owner'))
    if (!me) return gone()
    if (me === 'full') return full('calls', untilMidnight())
    await this.arrived(me)
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server, [me.id])
    server.send(JSON.stringify({ now: Date.now(), version: this.meta.version }))
    if (Number(request.headers.get('x-have')) !== this.meta.version) server.send(this.frame(await this.ctx.storage.get('blob')))
    return new Response(null, { status: 101, webSocket: client, headers: { 'sec-websocket-protocol': 'planner', 'x-linking': '1' } })
  }

  webSocketMessage() {
    // Devices only listen here; the ping is answered without waking this up.
    // Closing would still run once for every message on its way: stop instead.
    this.ctx.abort('listen only')
  }
  webSocketClose(ws, code) {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code) } catch { /* already closed */ }
  }
  webSocketError() {}
}
