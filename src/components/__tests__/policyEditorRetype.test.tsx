import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PolicyEditor } from '../PolicyEditor'
import { defaultPolicy } from '../../lib/defaultPolicy'
import type { PolicyConfig } from '../../lib/types'

// Number fields used to snap an emptied field back to the saved value, so
// Backspace on "8" then typing "7" produced 87.

afterEach(() => cleanup())

function setup() {
  let policy: PolicyConfig = { ...defaultPolicy, hoursPerWorkDay: 8 }
  const onChange = vi.fn((p: PolicyConfig) => {
    policy = p
    rerender(<PolicyEditor policy={policy} onChange={onChange} />)
  })
  const { rerender } = render(<PolicyEditor policy={policy} onChange={onChange} />)
  const field = () =>
    screen.getByText('Hours in a work day').parentElement!.querySelector('input') as HTMLInputElement
  return { field, onChange, current: () => policy }
}

describe('PolicyEditor number fields', () => {
  it('can be cleared and retyped', () => {
    const { field, current } = setup()
    fireEvent.change(field(), { target: { value: '' } })
    expect(field().value).toBe('')
    fireEvent.change(field(), { target: { value: '7' } })
    expect(current().hoursPerWorkDay).toBe(7)
    expect(field().value).toBe('7')
  })

  it('caps hours per day at 24 and shows the saved value after blur', () => {
    const { field, current } = setup()
    fireEvent.change(field(), { target: { value: '30' } })
    expect(current().hoursPerWorkDay).toBe(24)
    fireEvent.blur(field())
    expect(field().value).toBe('24')
  })
})

describe('How fast you earn vacation', () => {
  function steps(start: Partial<PolicyConfig> = {}) {
    let policy: PolicyConfig = { ...defaultPolicy, ...start }
    const onChange = (p: PolicyConfig) => { policy = p; rerender(<PolicyEditor policy={policy} onChange={onChange} />) }
    const { rerender } = render(<PolicyEditor policy={policy} onChange={onChange} />)
    return () => policy.accrualTiers.map((t) => [t.minYears, t.maxYears, t.hoursPerPayPeriod, t.label])
  }

  it('moves the end of the step before along, and names both', () => {
    const now = steps()
    fireEvent.change(screen.getByLabelText('Years before step 3'), { target: { value: '7' } })
    expect(now()).toEqual([[0, 1, 3.076, 'Year 1'], [1, 7, 3.076, 'Years 2–7'], [7, 10, 4.615, 'Years 8–10'], [10, null, 6.153, 'Years 11+']])
  })

  it('leaves half-typed years alone', () => {
    const now = steps()
    fireEvent.change(screen.getByLabelText('Years before step 4'), { target: { value: '1' } })
    expect(now()[3]).toEqual([10, null, 6.153, 'Years 11+'])
    fireEvent.change(screen.getByLabelText('Years before step 4'), { target: { value: '15' } })
    expect(now()[3]).toEqual([15, null, 6.153, 'Years 16+'])
  })

  it('leaves no years without a step when one is removed', () => {
    const now = steps()
    fireEvent.click(screen.getByLabelText('Remove step 2'))
    expect(now().map((t) => t.slice(0, 2))).toEqual([[0, 5], [5, 10], [10, null]])
    fireEvent.click(screen.getByLabelText('Remove step 1'))
    expect(now().map((t) => t.slice(0, 2))).toEqual([[0, 10], [10, null]])
    fireEvent.click(screen.getByLabelText('Remove step 2'))
    expect(now()).toEqual([[0, null, 4.615, 'Years 1+']])
  })

  it('keeps a name someone made up', () => {
    const now = steps({ accrualTiers: [{ minYears: 0, maxYears: 3, hoursPerPayPeriod: 3, label: 'Junior' }, { minYears: 3, maxYears: null, hoursPerPayPeriod: 5, label: 'Senior' }] })
    fireEvent.change(screen.getByLabelText('Years before step 2'), { target: { value: '4' } })
    expect(now().map((t) => t[3])).toEqual(['Junior', 'Senior'])
  })
})
