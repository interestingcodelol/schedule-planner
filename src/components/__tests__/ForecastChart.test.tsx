import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { ForecastChart } from '../ForecastChart'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const today = new Date(2026, 8, 29)
const rangeEnd = new Date(2026, 11, 31)
const samples = [
  { date: today, value: 59 },
  { date: new Date(2026, 10, 1), value: 40 },
  { date: rangeEnd, value: 10 },
]

function chart() {
  return (
    <ForecastChart
      samples={samples}
      valueAt={() => 30}
      today={today}
      rangeEnd={rangeEnd}
      accentRgb="59, 130, 246"
      formatValue={(n) => `${n}h`}
      ariaLabel="Projected balance"
      fill
    />
  )
}

describe('ForecastChart', () => {
  it('draws at a sensible default size where there is no layout', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    render(chart())
    expect(screen.getByRole('img', { name: 'Projected balance' }).getAttribute('viewBox')).toBe(
      '0 0 320 144',
    )
  })

  it('draws in real pixels at the size of its box, so text never scales', () => {
    class FakeObserver {
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeObserver)
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(412)
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(230)
    render(chart())
    const svg = screen.getByRole('img', { name: 'Projected balance' })
    expect(svg.getAttribute('viewBox')).toBe('0 0 412 230')
    // Month labels keep their 11 px size in user units = CSS pixels.
    for (const label of svg.querySelectorAll('text'))
      expect(label.getAttribute('font-size')).toBe('11')
    width.mockRestore()
    height.mockRestore()
  })
})
