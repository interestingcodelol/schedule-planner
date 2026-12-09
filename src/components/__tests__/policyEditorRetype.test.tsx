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
    screen.getByText('Hours per work day').parentElement!.querySelector('input') as HTMLInputElement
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
