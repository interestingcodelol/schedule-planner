import { describe, expect, it } from 'vitest'
import { defaultPolicy } from '../defaultPolicy'
import { computeAccrualTier } from '../projection'

describe('computeAccrualTier', () => {
  // A hire date in the future gives negative years of service; that used to
  // fall through to the TOP tier ("160 hrs/yr · Years 11+").
  it('uses the lowest tier before the first tier starts', () => {
    const lowest = defaultPolicy.accrualTiers.reduce((a, b) => (b.minYears < a.minYears ? b : a))
    expect(computeAccrualTier(defaultPolicy, -1)).toBe(lowest)
  })
})
