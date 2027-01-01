import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { loadInstantSnapshot } from '../lib/storage'
import { showToast } from '../lib/toastBus'
import type { AppState } from '../lib/types'
import { LinkEngine, type View } from './engine'
import { stable, useOther as takeOther, type Notice } from './merge'
import { readCode, type Slip } from './secret'
import { browserStore, dropAllCopies, ended } from './store'
import { describeNotice, deviceName } from './words'

export type Linking = {
  engine: LinkEngine
  view: View
  /** This browser can link at all. */
  able: boolean
  /** A code this page was opened with, or the code window asked for. */
  joining: Slip | 'ask' | null
  setJoining: (slip: Slip | 'ask' | null) => void
}
/** Off until its server stands: `VITE_LINKING=off` leaves every trace of it
 *  out of sight, and nothing is ever asked. */
export const LINKING = import.meta.env.VITE_LINKING !== 'off'
export const LinkingContext = createContext<Linking | null>(null)
export const useLink = () => useContext(LinkingContext)

const LOCK = 'schedule-planner-link'
const able = () => typeof crypto?.subtle === 'object' && typeof navigator.locks?.request === 'function'

/** Take the code out of the address at once: it must not stay in the history
 *  or in a copied link. */
function codeInAddress(): Slip | null {
  if (!LINKING || !location.hash.startsWith('#link=')) return null
  const slip = readCode(location.hash)
  history.replaceState(history.state, '', location.pathname + location.search)
  return slip
}

const demo = (s: AppState) => s.profile.displayName === 'Demo User'
const contents = (s: AppState) => stable({ ...s, savedAt: undefined, version: undefined })

type Options = {
  state: AppState | null
  /** Both stores were read and saves flow. Nothing is linked before that. */
  ready: boolean
  /** Set the plan to `to`, only if it still is `from`. */
  swap: (from: AppState | null, to: AppState) => void
  /** Change the plan as an ordinary edit. */
  edit: (change: (s: AppState) => AppState) => void
}

/** Call it after the planner's own saving effects: a merged plan counts as
 *  arrived once they have stored it. */
export function useLinking({ state, ready, swap, edit }: Options): Linking {
  const now = useRef(state)
  const waiting = useRef<{ to: AppState; done: (ok: boolean) => void } | null>(null)
  const unsavedSince = useRef(0)
  const acts = useRef({ swap, edit })
  useEffect(() => { acts.current = { swap, edit } }, [swap, edit])

  const [engine] = useState(() => new LinkEngine({
    net: { fetch: (...a) => fetch(...a), WebSocket: globalThis.WebSocket, origin: location.origin },
    store: {
      ...browserStore,
      writeLink: (link) => {
        browserStore.writeLink(link)
        if (link) ended.set(false)
      },
    },
    name: deviceName(),
    planner: {
      read: () => {
        const plan = now.current
        const stored = loadInstantSnapshot()?.state
        const saved = !plan || (!!stored && contents(stored) === contents(plan))
        if (saved) unsavedSince.current = 0
        else unsavedSince.current ||= Date.now()
        // A full localStorage never catches up; the planner then keeps the
        // plan in its other store, so don't wait for good.
        return { state: plan, saved: saved || Date.now() - unsavedSince.current > 5000 }
      },
      replace: (from, to) => new Promise((resolve) => {
        waiting.current?.done(false)
        const done = (ok: boolean) => {
          clearTimeout(late)
          waiting.current = null
          resolve(ok)
        }
        const late = setTimeout(() => done(now.current === to), 1500)
        waiting.current = { to, done }
        acts.current.swap(from, to)
      }),
    },
    onNotices: (notices) => tell(notices, (change) => acts.current.edit(change)),
  }))
  const view = useSyncExternalStore(engine.subscribe, () => engine.view)

  useEffect(() => {
    const before = now.current
    now.current = state
    waiting.current?.done(state === waiting.current.to)
    if (before && !state && ready) {
      void engine.cleared()
      void dropAllCopies().catch(() => {})
    } else if (before && state && demo(state) && !demo(before)) void engine.cleared()
    else engine.changed()
  }, [state, ready, engine])

  useEffect(() => { if (view.status === 'gone') ended.set(true) }, [view.status])

  // One tab looks after the link: the one in front.
  useEffect(() => {
    if (!LINKING || !ready || !able()) return
    let over = false
    let leading = false
    let release = () => {}
    const lead = () => {
      if (leading) return
      leading = true
      navigator.locks.request(LOCK, { steal: true }, () => new Promise<void>((resolve) => {
        release = resolve
        if (over) return resolve()
        void engine.start()
      })).catch(() => {
        // Another tab came to the front and took over.
        leading = false
        engine.stop()
      })
    }
    const look = () => {
      const front = document.visibilityState === 'visible'
      if (front) lead()
      if (leading) engine.setVisible(front)
    }
    const signal = () => { if (leading) engine.wake() }
    look()
    document.addEventListener('visibilitychange', look)
    window.addEventListener('focus', look)
    window.addEventListener('online', signal)
    return () => {
      over = true
      document.removeEventListener('visibilitychange', look)
      window.removeEventListener('focus', look)
      window.removeEventListener('online', signal)
      engine.stop()
      release()
    }
  }, [ready, engine])

  const [joining, setJoining] = useState<Slip | 'ask' | null>(codeInAddress)
  useEffect(() => {
    const look = () => {
      const slip = codeInAddress()
      if (slip) setJoining(slip)
    }
    window.addEventListener('hashchange', look)
    return () => window.removeEventListener('hashchange', look)
  }, [])

  const set = useCallback((slip: Slip | 'ask' | null) => setJoining(slip), [])
  return useMemo(() => ({ engine, view, able: able(), joining, setJoining: set }), [engine, view, joining, set])
}

/** One message at a time, the most important first. */
function tell(notices: Notice[], edit: Options['edit']) {
  const order: Notice['kind'][] = ['both-changed', 'typed', 'short', 'payout', 'deleted-and-changed', 'trimmed', 'same-day', 'logged-twice', 'settings', 'joined']
  const sorted = [...notices].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
  sorted.slice(0, 3).forEach((notice, i) => {
    const message = describeNotice(notice)
    if (!message) return
    setTimeout(() => showToast({
      message, duration: 12_000,
      ...(notice.kind === 'both-changed' ? { action: { label: 'Use the other', onClick: () => edit((s) => takeOther(s, notice)) } } : {}),
    }), 600 + i * 12_500)
  })
}
