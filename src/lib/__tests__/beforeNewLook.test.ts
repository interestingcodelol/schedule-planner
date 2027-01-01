import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateDemoState } from '../demoData'
import { clearState, keepPlanBeforeNewLook, parseImportedBackup, planBeforeNewLook, savePlanBeforeNewLook, saveState, STORAGE_KEY } from '../storage'

const COPY = 'schedule-planner-before-new-look'
const old = JSON.stringify({ ...generateDemoState(), version: 2, savedAt: 1, somethingOlder: 'kept too' })

describe('the plan from before the new look', () => {
  beforeEach(() => localStorage.clear())

  it('is set aside byte for byte, and later saves leave it alone', () => {
    localStorage.setItem(STORAGE_KEY, old)
    keepPlanBeforeNewLook()
    saveState({ ...JSON.parse(old), plannedVacations: [] })
    keepPlanBeforeNewLook()
    expect(localStorage.getItem(COPY)).toBe(old)
    expect(localStorage.getItem(STORAGE_KEY)).not.toBe(old)
  })

  it('comes back whole from the file it is saved as', async () => {
    localStorage.setItem(STORAGE_KEY, old)
    keepPlanBeforeNewLook()
    let blob: Blob | undefined
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { blob = b; return 'blob:x' }, revokeObjectURL: () => {} }))
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    savePlanBeforeNewLook(planBeforeNewLook()!)
    const text = await new Promise<string>((done) => { const r = new FileReader(); r.onload = () => done(String(r.result)); r.readAsText(blob!) })
    const back = parseImportedBackup(text)
    expect(back.ok && back.state).toEqual(JSON.parse(old))
    // It is no backup of today's plan, so the reminder doesn't take it for one.
    expect(localStorage.getItem('schedule-planner-last-export')).toBeNull()
  })

  it('makes nothing up for someone new, and goes when they start over', () => {
    keepPlanBeforeNewLook()
    expect(planBeforeNewLook()).toBeNull()
    localStorage.setItem(STORAGE_KEY, old)
    keepPlanBeforeNewLook()
    clearState()
    expect(localStorage.getItem(COPY)).toBeNull()
  })

  it('survives a browser that refuses to store it', () => {
    localStorage.setItem(STORAGE_KEY, old)
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
    expect(() => keepPlanBeforeNewLook()).not.toThrow()
    set.mockRestore()
    expect(localStorage.getItem(STORAGE_KEY)).toBe(old)
  })
})
