import { createHash, randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { start, stopAll } from './server.mjs'

afterEach(stopAll)

const id = () => randomBytes(16).toString('base64url')
const pass = () => randomBytes(32).toString('base64url')
const slip = (place, note = 'bm90ZQ') => JSON.stringify([{ place, note }])

async function linked(s) {
  const plan = id(), a = pass(), b = pass(), place = id()
  expect((await s.put(plan, a, 1, Buffer.from('one'))).status).toBe(200)
  expect((await s.call('POST', `/link/plans/${plan}/slip`, a, slip(place))).status).toBe(200)
  expect((await s.call('POST', `/link/claim/${place}`, b)).status).toBe(200)
  expect((await s.call('PUT', `/link/plans/${plan}/devices`, b, 'name')).status).toBe(200)
  return { plan, a, b, place }
}
const text = async (r) => Buffer.from(await r.arrayBuffer()).toString()

describe('the linking server', () => {
  it('keeps a plan, hands it to both devices, and refuses a write over one it was not told about', async () => {
    const s = start()
    const { plan, a, b } = await linked(s)
    expect(await text(await s.call('GET', `/link/plans/${plan}`, b))).toBe('one')
    expect((await s.call('GET', `/link/plans/${plan}?have=1`, b)).status).toBe(204)
    expect((await s.put(plan, b, 2, Buffer.from('two'))).status).toBe(200)
    const late = await s.put(plan, a, 2, Buffer.from('other two'))
    expect([late.status, (await late.json()).version]).toEqual([409, 2])
    for (const v of [1, 5]) expect((await s.put(plan, a, v)).status).toBe(409)
    expect(await text(await s.call('GET', `/link/plans/${plan}`, a))).toBe('two')
  })

  it('gives one same answer to every stranger', async () => {
    const s = start()
    const { plan, place } = await linked(s)
    const x = pass()
    const answers = await Promise.all([
      s.call('GET', `/link/plans/${plan}`, x), s.call('GET', `/link/plans/${id()}`, x), s.put(plan, x, 2), s.put(plan, x, 1), s.put(id(), x, 2),
      s.call('DELETE', `/link/plans/${plan}`, x), s.call('GET', `/link/plans/${plan}/devices`, x), s.call('PUT', `/link/plans/${plan}/devices`, x, 'me'),
      s.call('POST', `/link/plans/${plan}/slip`, x, slip(id())), s.call('DELETE', `/link/plans/${plan}/slip`, x), s.call('DELETE', `/link/plans/${plan}/devices/aaaaaaaaaaaa`, x),
      s.call('POST', `/link/claim/${place}`, x), s.call('POST', `/link/claim/${id()}`, x), s.call('GET', `/link/plans/${plan}`), s.call('GET', `/link/plans/${plan}`, 'short'),
      s.call('GET', `/link/plans/${plan}`, x, undefined, { origin: 'https://evil.example' }), s.call('GET', `/link/plans/${plan}/live`, x, undefined, { upgrade: 'websocket' }),
      s.call('GET', '/link/other', x),
    ])
    for (const r of answers) expect([r.status, await r.text()]).toEqual([404, '{"error":"gone"}'])
  })

  it('a code lets one device in, once; the same device may ask again', async () => {
    const s = start()
    const plan = id(), a = pass(), places = [id(), id()]
    await s.put(plan, a, 1)
    await s.call('POST', `/link/plans/${plan}/slip`, a, JSON.stringify(places.map((place, i) => ({ place, note: `note${i}` }))))
    const racers = Array.from({ length: 6 }, pass)
    const got = await Promise.all(racers.map((p, i) => s.call('POST', `/link/claim/${places[i % 2]}`, p)))
    expect(got.filter((r) => r.status === 200)).toHaveLength(1)
    const winner = racers[got.findIndex((r) => r.status === 200)]
    expect((await s.call('POST', `/link/claim/${places[0]}`, winner)).status).toBe(200)
    const list = await (await s.call('GET', `/link/plans/${plan}/devices`, a)).json()
    expect(list.devices).toHaveLength(2)
    expect(JSON.stringify(list)).not.toContain(createHash('sha256').update(a).digest('hex'))
  })

  it('a code runs out, a closed code is dead, and a new code replaces the old one', async () => {
    const s = start({ 'const SLIP_LIFE = 10 * MINUTE': 'const SLIP_LIFE = 700' })
    const plan = id(), a = pass(), one = id(), two = id(), three = id()
    await s.put(plan, a, 1)
    await s.call('POST', `/link/plans/${plan}/slip`, a, slip(one))
    await s.call('POST', `/link/plans/${plan}/slip`, a, slip(two))
    expect((await s.call('POST', `/link/claim/${one}`, pass())).status).toBe(404)
    await s.call('DELETE', `/link/plans/${plan}/slip`, a)
    expect((await s.call('POST', `/link/claim/${two}`, pass())).status).toBe(404)
    await s.call('POST', `/link/plans/${plan}/slip`, a, slip(three))
    await new Promise((r) => setTimeout(r, 900))
    expect((await s.call('POST', `/link/claim/${three}`, pass())).status).toBe(404)
  })

  it('a plan nobody joined goes by itself, a shared one after its long rest', async () => {
    const s = start({ 'const UNSHARED_LIFE = 5 * MINUTE': 'const UNSHARED_LIFE = 300', 'const SLIP_LIFE = 10 * MINUTE': 'const SLIP_LIFE = 300', 'const UNUSED_LIFE = 365 * DAY': 'const UNUSED_LIFE = 2500' })
    const { plan, a } = await linked(s)
    const lone = id(), x = pass()
    await s.put(lone, x, 1)
    await s.call('POST', `/link/plans/${lone}/slip`, x, slip(id()))
    await new Promise((r) => setTimeout(r, 1300))
    expect((await s.call('GET', `/link/plans/${lone}`, x)).status).toBe(404)
    expect((await s.call('GET', `/link/plans/${plan}`, a)).status).toBe(200)
    await new Promise((r) => setTimeout(r, 2200))
    expect((await s.call('GET', `/link/plans/${plan}`, a)).status).toBe(404)
  })

  it('a cut-off, changed or oversized send leaves the good copy alone', async () => {
    const s = start()
    const { plan, a } = await linked(s)
    const bad = [
      await s.call('PUT', `/link/plans/${plan}`, a, 'half', { 'x-version': '2', 'x-sum': '0'.repeat(32) }),
      await s.call('PUT', `/link/plans/${plan}`, a, new Uint8Array(256 * 1024 + 1), { 'x-version': '2' }),
      await s.call('PUT', `/link/plans/${plan}`, a, 'x', { 'x-version': 'two' }),
      await s.call('PUT', `/link/plans/${plan}`, a, 'x', { 'x-version': '1.5' }),
    ]
    expect(bad.map((r) => r.status)).toEqual([400, 413, 400, 400])
    expect(await text(await s.call('GET', `/link/plans/${plan}`, a))).toBe('one')
    expect((await s.put(plan, a, 2, new Uint8Array(256 * 1024))).status).toBe(200)
  })

  it('an unlinked device is out at once, and "delete the copy" leaves nothing', async () => {
    const s = start()
    const { plan, a, b } = await linked(s)
    const { devices } = await (await s.call('GET', `/link/plans/${plan}/devices`, a)).json()
    const other = devices.find((d) => !d.me)
    expect((await s.call('DELETE', `/link/plans/${plan}/devices/${other.id}`, a)).status).toBe(200)
    expect((await s.call('GET', `/link/plans/${plan}`, b)).status).toBe(404)
    expect((await s.put(plan, b, 2)).status).toBe(404)
    expect((await s.call('DELETE', `/link/plans/${plan}`, a)).status).toBe(200)
    expect((await s.call('GET', `/link/plans/${plan}`, a)).status).toBe(404)
  })

  it('tells the other open device within a moment, and shuts out an unlinked one', async () => {
    const s = start()
    const { plan, a, b } = await linked(s)
    const r = await s.call('GET', `/link/plans/${plan}/live?have=1`, undefined, undefined, { upgrade: 'websocket', 'sec-websocket-protocol': `planner, pass.${b}` })
    expect(r.status).toBe(101)
    const ws = r.webSocket
    const heard = []
    let closed = 0
    ws.addEventListener('message', (e) => heard.push(e.data))
    ws.addEventListener('close', (e) => { closed = e.code })
    ws.accept()
    ws.send('ping')
    await s.put(plan, a, 2, Buffer.from('two'))
    await new Promise((x) => setTimeout(x, 300))
    expect(JSON.parse(heard[0]).version).toBe(1)
    expect(heard).toContain('pong')
    const frame = Buffer.from(heard.find((h) => typeof h !== 'string'))
    expect([frame.readDoubleBE(0), frame.subarray(8).toString()]).toEqual([2, 'two'])
    const { devices } = await (await s.call('GET', `/link/plans/${plan}/devices`, a)).json()
    await s.call('DELETE', `/link/plans/${plan}/devices/${devices.find((d) => !d.me).id}`, a)
    await new Promise((x) => setTimeout(x, 300))
    expect(closed).toBe(4404)
  })

  it('says no past every cap, and never lets more through at once', async () => {
    const s = start({ 'writesPerDay: 300': 'writesPerDay: 3', 'devices: 8': 'devices: 3', 'newPlansPerDayFromOnePlace: 20': 'newPlansPerDayFromOnePlace: 2', 'slipsPerDay: 30': 'slipsPerDay: 3' })
    const { plan, a } = await linked(s)
    expect((await s.put(plan, a, 2)).status).toBe(200)
    expect((await s.put(plan, a, 3)).status).toBe(200)
    expect((await s.put(plan, a, 4)).status).toBe(429)
    const open2 = async () => { const p = id(); return [(await s.call('POST', `/link/plans/${plan}/slip`, a, slip(p))).status, (await s.call('POST', `/link/claim/${p}`, pass())).status] }
    expect(await open2()).toEqual([200, 200])
    expect(await open2()).toEqual([429, 404])
    const made = await Promise.all(Array.from({ length: 5 }, () => s.put(id(), pass(), 1)))
    expect(made.filter((r) => r.status === 200)).toHaveLength(1)
  })

  it('rests for the day at the cap, and when switched off', async () => {
    const s = start({ 'callsPerDay: 15000': 'callsPerDay: 5' })
    const { plan, a } = await linked(s)
    await s.call('GET', `/link/plans/${plan}`, a)
    await s.call('GET', `/link/plans/${plan}`, a)
    const r = await s.call('GET', `/link/plans/${plan}`, a)
    expect(r.status).toBe(503)
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0)
    expect((await start({}, { LINKING: 'off' }).put(id(), pass(), 1)).status).toBe(503)
  })
})
