import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, open, screen, seed, settle } from './kit'

vi.mock('../UpdateBanner', () => ({ UpdateBanner: () => null }))
vi.mock('../../lib/indexedDb', () => ({ loadStateFromIdb: async () => null, loadLegacyStateFromIdb: async () => null, hasV2MigrationInIdb: async () => false, saveStateToIdb: async () => {}, clearIdbState: async () => {} }))
afterEach(() => vi.useRealTimers())

const slider = () => screen.getByRole('slider')
const card = () => screen.getByLabelText('Your hours ahead')
const line = () => [...screen.getByTestId('day-line').children].map((e) => e.textContent).join(' ')
const gliding = () => card().hasAttribute('data-glide')
let clock = 0
const touch = async (type: string, x: number, y = 90, wait = 20) => act(async () => {
  const e = new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 7, isPrimary: true, clientX: x, clientY: y })
  Object.defineProperty(e, 'timeStamp', { value: (clock += wait) })
  slider().dispatchEvent(e)
  await new Promise((r) => setTimeout(r, wait))
})
// The chart is 350 wide where nothing is laid out. Day 0 is at 6, the last day at 344.
const at = (day: number) => 6 + (day / Number(slider().getAttribute('aria-valuemax'))) * 338
const start = async () => { await open(seed(), { wide: false }); }
const PORTUGAL = 151

describe('a finger along the hours', () => {
  it('shows every day it passes, and goes back to rest', async () => {
    await start()
    expect(gliding()).toBe(false)
    await touch('pointerdown', at(20))
    const seen: number[] = []
    for (let d = 20; d <= 60; d++) { await touch('pointermove', at(d)); seen.push(Number(slider().getAttribute('aria-valuenow'))) }
    expect(gliding()).toBe(true)
    expect(document.documentElement.classList.contains('sliding')).toBe(true)
    expect(seen).toEqual([...seen].sort((a, b) => a - b))
    expect(line()).toMatch(/^Feb 26 [\d.]+ hours$/)
    await touch('pointerup', at(60))
    expect(gliding()).toBe(false)
    expect(document.documentElement.classList.contains('sliding')).toBe(false)
  })
  it('keeps up with a fast slide and stays inside at both ends', async () => {
    await start()
    await touch('pointerdown', 40)
    await touch('pointermove', 900)
    expect(slider().getAttribute('aria-valuenow')).toBe(slider().getAttribute('aria-valuemax'))
    await touch('pointermove', -300)
    expect(slider().getAttribute('aria-valuenow')).toBe('0')
    await touch('pointerup', -300)
  })
  it('tells what a trip leaves when the finger is near its dot', async () => {
    await start()
    await touch('pointerdown', at(PORTUGAL) - 30)
    await touch('pointermove', at(PORTUGAL) + 2)
    expect(line()).toMatch(/^May 28 [\d.]+ after Portugal$/)
    await touch('pointerup', 0)
  })
  it('shows a day on a long press, with no menu', async () => {
    await start()
    await touch('pointerdown', at(40), 90, 600)
    expect(gliding()).toBe(true)
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    slider().dispatchEvent(menu)
    expect(menu.defaultPrevented).toBe(true)
    await touch('pointerup', at(40), 90, 500)
    expect(gliding()).toBe(false)
  })
  it('stays after a tap, long enough to read, and takes the trip next to it', async () => {
    await start()
    await touch('pointerdown', at(PORTUGAL) + 14)
    await touch('pointerup', at(PORTUGAL) + 14)
    await settle(300)
    expect(gliding()).toBe(true)
    expect(line()).toContain('Portugal')
    await act(async () => { await new Promise((r) => setTimeout(r, 3100)) })
    expect(gliding()).toBe(false)
  }, 9000)
  it('leaves the page to a finger that goes up or down', async () => {
    await start()
    await touch('pointerdown', at(40))
    await touch('pointermove', at(40) + 2, 110)
    await touch('pointercancel', at(40) + 2, 115)
    await settle(200)
    expect(gliding()).toBe(false)
  })
  it('goes by day and by trip on the keyboard', async () => {
    await start()
    const key = (k: string) => act(async () => { slider().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 400)) })
    await key('PageDown')
    expect(slider().getAttribute('aria-valuetext')).toMatch(/after Ski week$/)
    await key('PageDown')
    expect(slider().getAttribute('aria-valuetext')).toMatch(/after Portugal$/)
    await key('ArrowRight')
    expect(slider().getAttribute('aria-valuetext')).toMatch(/^May 29/)
    await key('Escape')
    expect(gliding()).toBe(false)
  })
  it('does the work of one frame in a small part of it', async () => {
    await start()
    await touch('pointerdown', 20)
    const took: number[] = []
    const raf = window.requestAnimationFrame
    window.requestAnimationFrame = ((f: FrameRequestCallback) => raf((t) => { const a = performance.now(); f(t); took.push(performance.now() - a) })) as typeof raf
    for (let x = 24; x < 340; x += 3) await touch('pointermove', x, 90, 17)
    window.requestAnimationFrame = raf
    await touch('pointerup', 340)
    took.sort((a, b) => a - b)
    console.info(`frames ${took.length}, middle ${took[took.length >> 1].toFixed(3)} ms, longest ${took[took.length - 1].toFixed(3)} ms`)
    expect(took.length).toBeGreaterThan(80)
    expect(took[Math.floor(took.length * 0.95)]).toBeLessThan(8)
  }, 9000)
})
