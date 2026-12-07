import { DB_NAME, DB_VERSION, STORE_NAME } from '../lib/indexedDb'
import { isPlannerKey, isPlannerRecord, type Snapshot } from './merge'

/** Open the planner database with the app's exact schema, so a bridge or
 *  receiver visit never leaves a database the full app can't open later
 *  (for example after a rollback to the full app on the previous address). */
function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Browser database could not be opened.'))
    request.onblocked = () => reject(new Error('Browser database is busy in another tab.'))
  })
}

/** True when the browser can say the database was never created. Lets the
 *  bridge skip creating an empty database for visitors with no data. */
async function databaseMissing(): Promise<boolean> {
  if (typeof indexedDB.databases !== 'function') return false
  try {
    const list = await indexedDB.databases()
    return !list.some((d) => d.name === DB_NAME)
  } catch {
    return false
  }
}

export async function readIdbRecords(skipIfMissing: boolean): Promise<Record<string, unknown>> {
  if (skipIfMissing && (await databaseMissing())) return {}
  const db = await openDb()
  try {
    return await new Promise((resolve, reject) => {
      const out: Record<string, unknown> = {}
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).openCursor()
      req.onsuccess = () => {
        const cursor = req.result
        if (!cursor) return
        if (typeof cursor.key === 'string' && isPlannerRecord(cursor.key)) out[cursor.key] = cursor.value
        cursor.continue()
      }
      tx.oncomplete = () => resolve(out)
      tx.onerror = () => reject(tx.error ?? new Error('Browser database read failed.'))
      tx.onabort = () => reject(tx.error ?? new Error('Browser database read was interrupted.'))
    })
  } finally {
    db.close()
  }
}

export function readLocalEntries(): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (key !== null && isPlannerKey(key)) {
      const value = localStorage.getItem(key)
      if (value !== null) out[key] = value
    }
  }
  return out
}

/** A read-only copy of everything the planner stores in this browser. */
export async function readSnapshot(skipMissingDb = false): Promise<Snapshot> {
  const idb = await readIdbRecords(skipMissingDb)
  return { format: 'schedule-planner-move', v: 1, local: readLocalEntries(), idb }
}

/** Write records in one transaction. With `onlyIfAbsent`, an existing record
 *  is never replaced. Resolves only after the browser commits. */
export async function putIdbRecords(records: Record<string, unknown>, onlyIfAbsent: boolean): Promise<void> {
  const keys = Object.keys(records)
  if (keys.length === 0) return
  const db = await openDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      for (const key of keys) {
        if (!onlyIfAbsent) {
          store.put(records[key], key)
          continue
        }
        const probe = store.getKey(key)
        probe.onsuccess = () => {
          if (probe.result === undefined) store.put(records[key], key)
        }
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('Browser database write failed.'))
      tx.onabort = () => reject(tx.error ?? new Error('Browser database write was interrupted.'))
    })
  } finally {
    db.close()
  }
}

export async function readIdbRecord(key: string): Promise<unknown> {
  const db = await openDb()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).get(key)
      req.onsuccess = () => resolve(req.result)
      tx.onerror = () => reject(tx.error ?? new Error('Browser database read failed.'))
    })
  } finally {
    db.close()
  }
}
