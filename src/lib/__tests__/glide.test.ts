import { describe, expect, it } from 'vitest'
import { addDays, format, parseISO, startOfDay } from 'date-fns'
import { between, pieces, settle, tapped } from '../glide'
import { generateDemoState } from '../demoData'
import { forecastSamples, forecastValueAt } from '../forecastSamples'

describe('the dot along the hours', () => {
  it('goes with the finger, never back and never with a jerk, also at a trip’s end', () => {
    for (const stops of [[], [100], [100, 118, 240], [100, 103, 104]]) {
      let was = settle(0, stops), speed = 1
      for (let x = 0.25; x <= 320; x += 0.25) {
        const now = settle(x, stops), v = (now - was) / 0.25
        expect(v).toBeGreaterThanOrEqual(-1e-9)
        expect(v).toBeLessThan(2)
        if (stops.length < 3 || stops[2] - stops[1] > 2) expect(Math.abs(v - speed)).toBeLessThan(0.5)
        was = now; speed = v
      }
    }
  })
  it('rests on a trip’s end for a finger next to it, and leaves the rest of the line alone', () => {
    for (const x of [97, 100, 103]) expect(settle(x, [100])).toBe(100)
    expect(settle(130, [100])).toBe(130)
    expect(tapped(114, [100])).toBe(100)
    expect(tapped(140, [100])).toBe(140)
  })
  it('stays on the line between two days', () => {
    expect(between([10, 20], 0.5)).toBe(15)
    expect(between([10, 20], 9)).toBe(20)
    expect(between([10, 20], -1)).toBe(10)
  })
  it('cuts the line where hours get low, and never colors one piece twice', () => {
    const [well, low] = pieces([[0, 20], [1, 12], [2, 16.18], [5, 16.18], [6, 8]], 16)
    expect(well).toEqual([[[0, 20], [0.5, 16]], [[expect.closeTo(1.957, 2), 16], [2, 16.18], [5, 16.18], [expect.closeTo(5.022, 2), 16]]])
    expect(low.map((r) => r.length)).toEqual([3, 2])
    expect(pieces([[0, 16], [1, 16]], 16)[1]).toEqual([])
  })
  it('can fill the days between the samples without asking again', () => {
    const state = generateDemoState(), today = startOfDay(new Date())
    for (const mode of ['vacation', 'sick'] as const) {
      const samples = forecastSamples(state, mode, today, addDays(today, 250))
      const at = new Map(samples.map((s) => [format(s.date, 'yyyy-MM-dd'), s.value]))
      let last = samples[0].value
      for (let i = 0; i < 250; i++) {
        const iso = format(addDays(today, i), 'yyyy-MM-dd')
        last = at.get(iso) ?? last
        expect(Math.abs(forecastValueAt(state, mode, parseISO(iso)) - last)).toBeLessThan(0.006)
      }
    }
  })
})
