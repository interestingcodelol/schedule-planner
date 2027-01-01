import { DB_NAME, DB_VERSION, STORE_NAME } from '../lib/indexedDb'
import type { AppState } from '../lib/types'
import { randomBytes, toText } from './secret'
import type { BaseRecord, LinkRecord, SavedCopy, Store } from './engine'

export const LINK_KEY = 'schedule-planner-link-v1'
const ENDED_KEY = 'schedule-planner-link-ended'
const LINE_KEY = 'schedule-planner-link-line-closed'
const COPIES_KEPT = 5

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const ask = indexedDB.open(DB_NAME, DB_VERSION)
    ask.onupgradeneeded = () => {
      if (!ask.result.objectStoreNames.contains(STORE_NAME)) ask.result.createObjectStore(STORE_NAME)
    }
    ask.onsuccess = () => resolve(ask.result)
    ask.onerror = () => reject(ask.error)
    ask.onblocked = () => reject(new Error('blocked'))
  })
}

/** Beside the planner's own records, under names it never reads. */
async function record<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode)
      const ask = work(tx.objectStore(STORE_NAME))
      tx.oncomplete = () => resolve(ask.result)
      tx.onerror = tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}
const get = <T,>(key: string) => record<T | undefined>('readonly', (s) => s.get(key) as IDBRequest<T | undefined>)
const put = (key: string, value: unknown) => record('readwrite', (s) => (value === null ? s.delete(key) : s.put(value, key)) as IDBRequest<unknown>)

const flag = {
  get: (key: string) => { try { return localStorage.getItem(key) !== null } catch { return false } },
  set: (key: string, on: boolean) => {
    try {
      if (on) localStorage.setItem(key, '1')
      else localStorage.removeItem(key)
    } catch { /* only a note was not kept */ }
  },
}
export const ended = { get: () => flag.get(ENDED_KEY), set: (on: boolean) => flag.set(ENDED_KEY, on) }
export const lineClosed = { get: () => flag.get(LINE_KEY), set: () => flag.set(LINE_KEY, true) }

export const readCopies = async (): Promise<SavedCopy[]> => (await get<SavedCopy[]>('link-copies').catch(() => undefined)) ?? []
export async function dropCopy(id: string): Promise<void> {
  await put('link-copies', (await readCopies()).filter((c) => c.id !== id))
}
export const dropAllCopies = () => put('link-copies', null)

export const browserStore: Store = {
  readLink() {
    try {
      const link = JSON.parse(localStorage.getItem(LINK_KEY) ?? 'null') as LinkRecord | null
      return link?.v === 1 ? link : null
    } catch {
      return null
    }
  },
  writeLink(link) {
    if (link) localStorage.setItem(LINK_KEY, JSON.stringify(link))
    else localStorage.removeItem(LINK_KEY)
  },
  readBase: async () => (await get<BaseRecord>('link-base')) ?? null,
  writeBase: async (base) => void (await put('link-base', base)),
  addCopy: async (copy) => {
    const list = [copy, ...(await get<SavedCopy[]>('link-copies') ?? [])].slice(0, COPIES_KEPT)
    await put('link-copies', list)
  },
}

export const keepCopy = (state: AppState) =>
  browserStore.addCopy({ id: toText(randomBytes(6)), at: Date.now(), from: '', state })
