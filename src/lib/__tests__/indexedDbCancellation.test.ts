import { afterEach, describe, expect, it, vi } from 'vitest'
import { IDB_MIGRATION_KEY, saveStateToIdb, STATE_KEY } from '../indexedDb'
import type { AppState } from '../types'

afterEach(() => { vi.unstubAllGlobals() })

// Drive IndexedDB's open and transaction callbacks separately. No real
// database or planner is touched.
function delayedDatabase() {
  const put = vi.fn()
  const tx = {
    objectStore: () => ({ put }),
    oncomplete: () => {},
    onabort: () => {},
    abort: vi.fn(() => tx.onabort()),
  }
  const close = vi.fn()
  const transaction = vi.fn(() => tx)
  const request = { result: { transaction, close }, onsuccess: () => {} }
  vi.stubGlobal('indexedDB', { open: () => request })
  return { request, tx, transaction, put, close }
}

describe('hydration mirror cancellation', () => {
  const state = { savedAt: 100 } as AppState

  it('closes a database opened after timeout without starting a write', async () => {
    const { request, transaction, close } = delayedDatabase()
    const attempt = new AbortController()
    const write = saveStateToIdb(state, attempt.signal)
    attempt.abort()
    request.onsuccess()
    await write
    expect(transaction).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledOnce()
  })

  it('aborts the pending transaction if a retry expires after opening', async () => {
    const { request, tx, put, close } = delayedDatabase()
    const attempt = new AbortController()
    const write = saveStateToIdb(state, attempt.signal)
    request.onsuccess()
    await Promise.resolve()
    expect(put).toHaveBeenCalledWith(state, STATE_KEY)
    expect(put).toHaveBeenCalledWith(true, IDB_MIGRATION_KEY)
    attempt.abort()
    await write
    expect(tx.abort).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it('does not cancel a completed mirror when the component unmounts', async () => {
    const { request, tx, close } = delayedDatabase()
    const attempt = new AbortController()
    const write = saveStateToIdb(state, attempt.signal)
    request.onsuccess()
    await Promise.resolve()
    tx.oncomplete()
    await write
    attempt.abort()
    expect(tx.abort).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledOnce()
  })
})
