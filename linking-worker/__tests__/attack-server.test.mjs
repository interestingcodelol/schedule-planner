import { randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { start, stopAll } from './server.mjs'
afterEach(stopAll)
const id = () => randomBytes(16).toString('base64url')
const pass = () => randomBytes(32).toString('base64url')
const slip = (place, note = 'bm90ZQ') => JSON.stringify([{ place, note }])
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function linked(s) {
  const plan = id(), a = pass(), b = pass(), place = id()
  await s.put(plan, a, 1, Buffer.from('one'))
  await s.call('POST', `/link/plans/${plan}/slip`, a, slip(place))
  await s.call('POST', `/link/claim/${place}`, b)
  return { plan, a, b, place }
}
const live = async (s, plan, p) => {
  const r = await s.call('GET', `/link/plans/${plan}/live?have=1`, undefined, undefined, { upgrade: 'websocket', 'sec-websocket-protocol': `planner, pass.${p}` })
  const ws = r.webSocket
  const heard = []
  let closed = 0
  ws?.addEventListener('message', (e) => heard.push(e.data))
  ws?.addEventListener('close', (e) => { closed = e.code })
  ws?.accept()
  return { status: r.status, ws, heard, closed: () => closed }
}
const devicesOf = async (s, plan, p) => (await (await s.call('GET', `/link/plans/${plan}/devices`, p)).json()).devices

describe('costs', () => {
  it('S1 messages sent up an open line are bounded', async () => {
    const s = start({
      "webSocketMessage() {": "webSocketMessage() { globalThis.N = (globalThis.N ?? 0) + 1;",
      "'x-now': String(Date.now()), ...(body": "'x-now': String(Date.now()), 'x-n': String(globalThis.N ?? 0), ...(body",
    })
    const { plan, a, b } = await linked(s)
    const l = await live(s, plan, b)
    for (let i = 0; i < 5000; i++) try { l.ws.send('x') } catch { break }
    await wait(1500)
    const n = Number((await s.call('GET', `/link/plans/${plan}/devices`, a)).headers.get('x-n'))
    expect(n).toBeLessThan(50)
  })
  it('S2 one person can not make every plan of the day from many addresses (IPv6)', async () => {
    const s = start({ 'newPlansPerDayFromOnePlace: 20': 'newPlansPerDayFromOnePlace: 2', 'newPlansPerDay: 200': 'newPlansPerDay: 6' })
    const made = []
    for (let i = 0; i < 6; i++) made.push((await s.call('PUT', `/link/plans/${id()}`, pass(), 'x', { 'x-version': '1', 'cf-connecting-ip': `2001:db8:1:1::${i}` })).status)
    const victim = (await s.call('PUT', `/link/plans/${id()}`, pass(), 'x', { 'x-version': '1', 'cf-connecting-ip': '203.0.113.9' })).status
    expect(victim).toBe(200)
  })
  it('S3 a stranger without any plan can not use up the day for everyone', async () => {
    const s = start({ 'callsPerDay: 15000': 'callsPerDay: 60', 'callsPerDayFromOnePlace: 3000': 'callsPerDayFromOnePlace: 20' })
    const { plan, a } = await linked(s)
    for (let i = 0; i < 60; i++) await s.call('GET', `/link/plans/${id()}`, pass(), undefined, { 'cf-connecting-ip': `2001:db8:0:7:${i}::1` })
    expect((await s.call('GET', `/link/plans/${plan}`, a)).status).toBe(200)
  })
  it('S4 races: devices, codes, writes, gate, all at once', async () => {
    const s = start({ 'devices: 8': 'devices: 3', 'writesPerDay: 300': 'writesPerDay: 5', 'slipsPerDay: 30': 'slipsPerDay: 4', 'callsPerDay: 15000': 'callsPerDay: 150' })
    const { plan, a, b } = await linked(s)
    const w = await Promise.all(Array.from({ length: 20 }, () => s.put(plan, a, 2)))
    expect(w.filter((r) => r.status === 200)).toHaveLength(1)
    let v = 2
    for (let i = 0; i < 8; i++) if ((await s.put(plan, b, v + 1)).status === 200) v++
    expect(v).toBe(5)
    const places = Array.from({ length: 10 }, id)
    const o = await Promise.all(places.map((p) => s.call('POST', `/link/plans/${plan}/slip`, a, slip(p))))
    expect(o.filter((r) => r.status === 200)).toHaveLength(3)
    const c = await Promise.all(places.flatMap((p) => [s.call('POST', `/link/claim/${p}`, pass()), s.call('POST', `/link/claim/${p}`, pass())]))
    expect(c.filter((r) => r.status === 200)).toHaveLength(1)
    expect(await devicesOf(s, plan, a)).toHaveLength(3)
    const all = await Promise.all(Array.from({ length: 200 }, () => s.call('GET', `/link/plans/${plan}`, a)))
    expect(all.filter((r) => r.status === 200).length).toBeLessThan(110)
  })
  it('S5 same new plan made twice at once: one wins, one count', async () => {
    const s = start({ 'plans: 5000': 'plans: 2' })
    const plan = id(), a = pass()
    const r = await Promise.all(Array.from({ length: 6 }, (_, i) => s.put(plan, i ? pass() : a, 1)))
    expect(r.filter((x) => x.status === 200)).toHaveLength(1)
    expect((await s.put(id(), pass(), 1)).status).toBe(200)
    expect((await s.put(id(), pass(), 1)).status).toBe(429)
  })
})

describe('out is out', () => {
  it('S6 an unlinked device: open line, old code, own code, remake, all dead', async () => {
    const s = start()
    const { plan, a, b, place } = await linked(s)
    const l = await live(s, plan, b)
    const l2 = await live(s, plan, b)
    const own = id()
    expect((await s.call('POST', `/link/plans/${plan}/slip`, b, slip(own))).status).toBe(200)
    const other = (await devicesOf(s, plan, a)).find((d) => !d.me)
    await Promise.all([s.call('DELETE', `/link/plans/${plan}/devices/${other.id}`, a), s.call('POST', `/link/plans/${plan}/slip`, b, slip(id()))])
    const before = l.heard.length
    await s.put(plan, a, 2, Buffer.from('secret'))
    await wait(200)
    expect(l2.heard.some((h) => typeof h !== 'string')).toBe(false)
    expect(l.heard.slice(before).some((h) => typeof h !== 'string')).toBe(false)
    expect([l.heard.at(-1), l2.heard.at(-1)]).toEqual(['gone', 'gone'])
    for (const p of [own, place]) for (const who of [b, pass()]) expect((await s.call('POST', `/link/claim/${p}`, who)).status).toBe(404)
    expect((await live(s, plan, b)).status).toBe(404)
    expect((await s.put(plan, b, 1)).status).toBe(404)
    expect((await s.call('DELETE', `/link/plans/${plan}`, b)).status).toBe(404)
  })
  it('S7 a device about to be unlinked can not leave a second way in', async () => {
    const s = start()
    const { plan, a, b } = await linked(s)
    const hidden = pass(), p = id()
    await s.call('POST', `/link/plans/${plan}/slip`, b, slip(p))
    await s.call('POST', `/link/claim/${p}`, hidden)
    const list = await devicesOf(s, plan, a)
    await s.call('DELETE', `/link/plans/${plan}/devices/${list[1].id}`, a)
    expect(list).toHaveLength(3)
  })
  it('S8 past its daily calls a device hears "wait", never "gone"', async () => {
    const s = start({ 'callsPerPlanPerDay: 2000': 'callsPerPlanPerDay: 5' })
    const { plan, a } = await linked(s)
    for (let i = 0; i < 6; i++) await s.call('GET', `/link/plans/${plan}`, a)
    expect([(await s.call('GET', `/link/plans/${plan}`, a)).status, (await s.call('GET', `/link/plans/${plan}/devices`, a)).status]).toEqual([429, 429])
  })
  it('S9 a joiner who says no leaves nothing for a year behind', async () => {
    const s = start({ 'const UNSHARED_LIFE = 5 * MINUTE': 'const UNSHARED_LIFE = 300' })
    const { plan, a, b } = await linked(s)
    const me = (await devicesOf(s, plan, b)).find((d) => d.me)
    await s.call('DELETE', `/link/plans/${plan}/devices/${me.id}`, b)
    await wait(1200)
    expect((await s.call('GET', `/link/plans/${plan}`, a)).status).toBe(404)
  })
  it('S10 odd input: __proto__ place, huge version, wrong have, two passes, notes with quotes', async () => {
    const s = start()
    const { plan, a } = await linked(s)
    const st = []
    st.push((await s.call('POST', '/link/claim/__proto__xxxxxxxxxxxxx', pass())).status)
    st.push((await s.put(plan, a, 9007199254740991)).status)
    st.push((await s.call('GET', `/link/plans/${plan}?have=NaN`, a)).status)
    st.push((await s.call('POST', `/link/plans/${plan}/slip`, a, JSON.stringify([{ place: id(), note: '"<x>' }]))).status)
    st.push((await s.call('POST', `/link/plans/${plan}/slip`, a, '{"length":1}')).status)
    st.push((await s.call('HEAD', `/link/plans/${plan}`, a)).status, (await s.call('OPTIONS', `/link/plans/${plan}`, a)).status)
    expect(st).toEqual([404, 409, 200, 400, 400, 404, 404])
  })
})
