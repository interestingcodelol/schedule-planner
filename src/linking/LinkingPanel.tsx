import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Copy, Laptop, Smartphone, X } from 'lucide-react'
import { format, isToday } from 'date-fns'
import { useAppState } from '../context'
import { showToast } from '../lib/toastBus'
import { usePhone } from '../lib/usePhone'
import { useSheet } from '../lib/useSheet'
import { getNowInZone } from '../lib/timeUtils'
import { LinkProblem, type Device, type Problem, type SavedCopy } from './engine'
import { qrSquares } from './qr'
import { showCode } from './secret'
import { dropCopy, ended, keepCopy, readCopies } from './store'
import { useLink } from './useLinking'
import { plain, primary, quiet } from './ui'
import { describePlan, isPhone, PROBLEM, STATUS } from './words'

const small = 'text-sm text-gray-600 dark:text-gray-400 leading-relaxed'
const heading = 'text-sm font-semibold text-gray-700 dark:text-gray-300'

const other = () => (isPhone() ? 'computer' : 'phone')
const problemOf = (e: unknown): Problem => (e instanceof LinkProblem ? e.why : 'unreachable')

function day(iso: string): string {
  const today = getNowInZone('UTC').isoDate
  return iso === today ? 'today' : format(new Date(`${iso}T12:00:00`), 'MMM d')
}

/** Settings, Devices. */
export function LinkingPanel() {
  const link = useLink()
  const { isDemo } = useAppState()
  const [showCodeSheet, setShowCodeSheet] = useState(false)
  const [wasEnded, setWasEnded] = useState(ended.get)
  const [sure, setSure] = useState<string | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const engine = link?.engine
  useEffect(() => { void engine?.loadDevices() }, [engine])
  if (!link || !engine) return null
  const { view, able } = link

  const act = (work: () => Promise<void>) => {
    setProblem(null)
    work().then(() => setSure(null), (e: unknown) => setProblem(problemOf(e)))
  }

  if (!able) return <p className={small}>This browser is too old to link devices. Use a backup file to move your plan.</p>

  return (
    <div className="space-y-6">
      {!view.linked ? (
        <section>
          {wasEnded && (
            <div className="mb-5 flex items-start justify-between gap-3 rounded-xl border border-gray-200 dark:border-gray-700/60 p-4">
              <p className="text-sm">This device is no longer linked. Its plan is still here.</p>
              <button aria-label="Close" className="p-1 text-gray-500 hover:text-gray-300" onClick={() => { ended.set(false); setWasEnded(false); engine.seenGone() }}>
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
          <h3 className={heading}>Use it on your {other()}</h3>
          <p className={`${small} mt-1`}>Link your {other()} once and both show the same plan. No account.</p>
          <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
            <button className={primary} disabled={isDemo} onClick={() => setShowCodeSheet(true)}>
              {isPhone() ? <Laptop className="w-4 h-4" /> : <Smartphone className="w-4 h-4" />}
              Link a {other()}
            </button>
            <button className={quiet} onClick={() => link.setJoining('ask')}>I have a code</button>
          </div>
          {isDemo && <p className={`${small} mt-2`}>Set up your own plan first. This one is a demo.</p>}
        </section>
      ) : (
        <>
          <section>
            <h3 className={heading}>Linked devices</h3>
            <p className={`${small} mt-1`} role="status">{STATUS[view.status]}</p>
            <ul className="mt-3 divide-y divide-gray-200/60 dark:divide-gray-700/40">
              {[...view.devices].sort((a, b) => Number(b.me) - Number(a.me)).map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-3 min-h-14">
                  <span className="min-w-0">
                    <span className="block text-sm font-medium truncate">{d.name || 'New device'}</span>
                    <span className="block text-xs text-gray-600 dark:text-gray-400">{d.me ? 'This device' : `Last used ${day(d.day)}`}</span>
                  </span>
                  {sure === d.id ? (
                    <span className="flex shrink-0 -mr-2">
                      <button className={`${plain} dark:text-red-400 text-red-600`} onClick={() => act(() => engine.unlink(d))}>Unlink</button>
                      <button className={`${plain} dark:text-gray-400 text-gray-600`} onClick={() => setSure(null)}>Keep</button>
                    </span>
                  ) : <button className={`${plain} -mr-2`} onClick={() => setSure(d.id)} aria-label={`Unlink ${d.name || 'new device'}`}>Unlink</button>}
                </li>
              ))}
            </ul>
            {sure && sure !== 'stop' && <p className={small}>It keeps the plan it has now, but gets nothing new.</p>}
            <button className={`${quiet} mt-3 w-full`} disabled={view.devices.length >= 8} onClick={() => setShowCodeSheet(true)}>Link another device</button>
          </section>
          <SavedCopies />
          <section className="border-t border-gray-200/60 dark:border-gray-700/40 pt-5">
            {sure === 'stop' ? (
              <>
                <p className="text-sm">Stop on every device? Each keeps the plan it has now, and the linked copy is deleted.</p>
                <div className="mt-3 grid grid-cols-2 gap-2.5">
                  <button className={`${quiet} dark:text-red-400 text-red-600`} onClick={() => act(() => engine.stopLinking())}>Stop linking</button>
                  <button className={quiet} onClick={() => setSure(null)}>Keep linking</button>
                </div>
              </>
            ) : <button className={`${plain} -ml-2 -mt-3`} onClick={() => setSure('stop')}>Stop linking and delete the copy</button>}
            <p className={`${small} mt-1`}>
              Only your linked devices can read the copy. If you lose them all, only a backup file brings your plan back.
              A copy nobody opens for a year is deleted.
            </p>
          </section>
        </>
      )}
      {problem && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{PROBLEM[problem]}</p>}
      {!view.linked && <SavedCopies />}
      {showCodeSheet && <CodeSheet onClose={() => setShowCodeSheet(false)} />}
    </div>
  )
}

/** The plan that was not chosen when two devices were linked. */
function SavedCopies() {
  const { state, importState } = useAppState()
  const link = useLink()
  const [copies, setCopies] = useState<SavedCopy[]>([])
  const [asking, setAsking] = useState<{ id: string; what: 'back' | 'drop' } | null>(null)
  const load = useCallback(() => void readCopies().then(setCopies), [])
  useEffect(load, [load, state])
  if (copies.length === 0) return null

  const putBack = async (copy: SavedCopy) => {
    try {
      // Swapped, not replaced: the plan on screen becomes the saved copy.
      await keepCopy(state)
      importState(copy.state)
      await dropCopy(copy.id)
      showToast({ message: 'Saved plan put back. The one you had is now the saved copy.', duration: 6000 })
    } catch {
      showToast({ message: "This browser's storage is full, so nothing was changed.", duration: 8000 })
    }
    setAsking(null)
    load()
  }

  return (
    <section className="border-t border-gray-200/60 dark:border-gray-700/40 pt-5">
      <h3 className={heading}>Saved copy</h3>
      <ul className="mt-2 space-y-4">
        {copies.map((copy) => (
          <li key={copy.id}>
            <p className="text-sm">{describePlan(copy.state)}</p>
            <p className="text-xs text-gray-600 dark:text-gray-400">
              {copy.from ? `From ${copy.from}` : 'From this device'}, {isToday(copy.at) ? 'today' : format(copy.at, 'MMM d')}
            </p>
            {asking?.id !== copy.id ? (
              <div className="flex gap-2 -ml-2">
                <button className={plain} onClick={() => setAsking({ id: copy.id, what: 'back' })}>Put it back</button>
                <button className={`${plain} dark:text-gray-400 text-gray-600`} onClick={() => setAsking({ id: copy.id, what: 'drop' })}>Delete</button>
              </div>
            ) : (
              <div className="mt-2 rounded-xl border border-gray-200 dark:border-gray-700/60 p-4">
                <p className="text-sm">
                  {asking.what === 'drop' ? 'Delete this copy for good?'
                    : `Use this plan${link?.view.linked ? ' on every linked device' : ''}? The plan you have now becomes the saved copy.`}
                </p>
                <div className="mt-3 grid grid-cols-2 gap-2.5">
                  <button className={quiet} onClick={() => (asking.what === 'back' ? void putBack(copy) : void dropCopy(copy.id).then(load))}>
                    {asking.what === 'back' ? 'Put it back' : 'Delete'}
                  </button>
                  <button className={quiet} onClick={() => setAsking(null)}>Cancel</button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

export function Dialog({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const close = useSheet(box, usePhone(), onClose)
  // The box itself takes the focus, so no button starts with a ring around it.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    if (!box.current?.contains(before)) box.current?.focus()
    return () => before?.focus?.()
  }, [])
  useEffect(() => {
    // First in line, so Settings behind it hears neither Escape nor Tab.
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Tab') return
      e.stopPropagation()
      if (e.key === 'Escape') return close()
      const stops = [...(box.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input') ?? [])]
      const at = stops.indexOf(document.activeElement as HTMLElement)
      const next = e.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : (at + 1) % stops.length
      e.preventDefault()
      stops[next]?.focus()
    }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [close])
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/50 animate-dim sm:p-4">
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label={label}
        className="relative w-full sm:max-w-sm max-h-[92dvh] overflow-y-auto overscroll-contain rounded-t-2xl sm:rounded-2xl bg-white dark:bg-gray-900 border border-gray-200/80 dark:border-gray-700/60 max-sm:border-x-0 max-sm:border-b-0 max-sm:animate-sheet-in sm:animate-slide-up shadow-2xl p-5 sm:p-6 max-sm:pb-[calc(1.25rem+env(safe-area-inset-bottom))] outline-none text-gray-900 dark:text-gray-100 text-left">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-lg font-semibold">{label}</h2>
          <button onClick={close} aria-label="Close" className="-mr-2 -mt-1.5 min-h-11 min-w-11 flex items-center justify-center rounded-xl text-gray-500 hover:text-gray-300">
            <X className="w-5 h-5" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  )
}

function ScanCode({ text }: { text: string }) {
  const { path, size } = useMemo(() => {
    const squares = qrSquares(text)
    const rows = squares.flatMap((row, r) => row.flatMap((dark, c) => (dark ? [`M${c + 4} ${r + 4}h1v1h-1z`] : [])))
    return { path: rows.join(''), size: squares.length + 8 }
  }, [text])
  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Code to scan" shapeRendering="crispEdges" className="w-52 h-52 rounded-xl">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  )
}

function CodeSheet({ onClose }: { onClose: () => void }) {
  const { engine, view } = useLink()!
  const [problem, setProblem] = useState<Problem | null>(null)
  const [over, setOver] = useState(false)
  const [copied, setCopied] = useState(false)
  const { code, joined } = view
  const make = useCallback(() => {
    engine.makeCode().then(() => {
      setProblem(null)
      setOver(false)
    }, (e: unknown) => setProblem(problemOf(e)))
  }, [engine])
  useEffect(make, [make])
  useEffect(() => () => { void engine.closeCode() }, [engine])
  useEffect(() => {
    if (!code) return
    const t = setTimeout(() => setOver(true), Math.max(0, code.until - Date.now()))
    return () => clearTimeout(t)
  }, [code])

  if (joined) return <Dialog label={`${joined.name || 'A device'} is linked`} onClose={onClose}><Joined device={joined} onClose={onClose} /></Dialog>

  const typed = code ? showCode(code.typed) : ''
  const more = view.linked
  const title = more ? 'Link another device' : `Link a ${other()}`
  return (
    <Dialog label={title} onClose={onClose}>
      {problem ? (
        <>
          <p className="mt-3 text-sm" role="alert">{PROBLEM[problem]}</p>
          <button className={`${primary} mt-5 w-full`} onClick={make}>Try again</button>
        </>
      ) : over ? (
        <>
          <p className="mt-3 text-sm">This code has run out.</p>
          <button className={`${primary} mt-5 w-full`} onClick={make}>New code</button>
        </>
      ) : (
        <>
          {!isPhone() && (
            <>
              <p className={`${small} mt-2`}>Scan this with your phone's camera.</p>
              <div className="mt-4 flex justify-center min-h-52">{code && <ScanCode text={code.link} />}</div>
              <p className={`${small} mt-4`}>Is the planner on your phone's home screen? Open it there and type this code:</p>
            </>
          )}
          {isPhone() && (
            <p className={`${small} mt-2`}>
              On {more ? 'the other device' : 'your computer'}, open {location.host} and choose "I have a code". It's on the first screen, or in Settings, Devices.
            </p>
          )}
          <p className="mt-3 text-center text-2xl font-semibold tracking-[0.12em] tabular-nums min-h-8" aria-label={`Code ${[...typed].join(' ')}`}>{typed}</p>
          {isPhone() && code && (
            <button className={`${quiet} mt-3 w-full`} onClick={() => void navigator.clipboard?.writeText(typed).then(() => setCopied(true), () => {})}>
              {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}{copied ? 'Copied' : 'Copy the code'}
            </button>
          )}
          <p className={`${small} mt-4`}>Works once, for 10 minutes.<br />Only link your own devices.</p>
        </>
      )}
    </Dialog>
  )
}

function Joined({ device, onClose }: { device: Device; onClose: () => void }) {
  const { engine } = useLink()!
  const [failed, setFailed] = useState(false)
  return (
    <>
      <p className={`${small} mt-2`}>Both now show the same plan.</p>
      <button className={`${primary} mt-5 w-full`} onClick={onClose}>Done</button>
      <button className={`${plain} mt-2 w-full`} onClick={() => engine.unlink(device).then(onClose, () => setFailed(true))}>Not yours? Unlink it</button>
      {failed && <p className="mt-2 text-sm text-red-600 dark:text-red-400" role="alert">{PROBLEM.unreachable}</p>}
    </>
  )
}
