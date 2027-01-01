import { describe, expect, it } from 'vitest'
import { placeCard, ringAround, type Box, type Side } from '../tourPlace'

const over = (a: Box, b: Box) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height

describe('the card of a tour step', () => {
  const phone = { width: 390, height: 664 }
  const small = { width: 320, height: 568 }
  const cases: [string, Box, { width: number; height: number }, { width: number; height: number }, Side][] = [
    ['answer on a phone', { top: 60, left: 20, width: 350, height: 240 }, { width: 366, height: 260 }, phone, 'bottom'],
    ['numbers low on a phone', { top: 420, left: 20, width: 350, height: 190 }, { width: 366, height: 260 }, phone, 'top'],
    ['bank hours low on a phone', { top: 560, left: 200, width: 170, height: 80 }, { width: 366, height: 230 }, phone, 'bottom'],
    ['the tabs', { top: 510, left: 0, width: 320, height: 58 }, { width: 296, height: 320 }, small, 'top'],
    ['the calendar on a computer', { top: 124, left: 24, width: 934, height: 846 }, { width: 400, height: 286 }, { width: 1440, height: 992 }, 'right'],
    ['the answer on a computer', { top: 240, left: 990, width: 426, height: 280 }, { width: 400, height: 258 }, { width: 1440, height: 992 }, 'left'],
  ]
  it.each(cases)('leaves %s in view', (_, target, card, screen, want) => {
    const ring = ringAround(target, screen)
    const at = placeCard(ring, card, screen, want)
    expect(over(ring, { ...at, ...card })).toBe(false)
    expect(at.left).toBeGreaterThanOrEqual(12)
    expect(at.top).toBeGreaterThanOrEqual(12)
    expect(at.left + card.width).toBeLessThanOrEqual(screen.width - 12)
    expect(at.top + card.height).toBeLessThanOrEqual(screen.height - 12)
  })
  it('stays at the bottom when nothing fits, with the start of the answer above it', () => {
    const ring = ringAround({ top: 60, left: 16, width: 288, height: 300 }, small)
    const at = placeCard(ring, { width: 296, height: 330 }, small, 'bottom')
    expect(at.top).toBe(568 - 330 - 12)
    expect(at.top - ring.top).toBeGreaterThan(150)
  })
  it('keeps the ring on the screen', () => {
    expect(ringAround({ top: 510, left: 0, width: 320, height: 58 }, small)).toEqual({ top: 504, left: 3, width: 314, height: 61 })
  })
})
