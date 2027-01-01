import { useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { showToast } from '../lib/toastBus'
import type { AppState } from '../lib/types'
import { Dialog } from './LinkingPanel'
import { plain, primary, quiet } from './ui'
import { LinkProblem, type Offer, type Problem } from './engine'
import { readCode, type Slip } from './secret'
import { useLink } from './useLinking'
import { describePlan, isHomeScreen, isIos, isPhone, PROBLEM } from './words'

const small = 'text-sm text-gray-600 dark:text-gray-400 leading-relaxed'
const here = () => (isPhone() ? 'phone' : 'computer')

/** Everything a device sees when it joins. It is on top of the planner, or of
 *  the welcome screen when there is no plan yet. */
export function JoinScreen({ state }: { state: AppState | null }) {
  const link = useLink()
  if (!link?.joining) return null
  return <Join key={typeof link.joining === 'string' ? 'ask' : link.joining.secret} first={link.joining} state={state} />
}

type Step = 'where' | 'copy' | 'type' | 'confirm' | 'choose'

function Join({ first, state }: { first: Slip | 'ask'; state: AppState | null }) {
  const { engine, setJoining, able } = useLink()!
  const [slip, setSlip] = useState<Slip | null>(first === 'ask' ? null : first)
  const [step, setStep] = useState<Step>(first === 'ask' ? 'type' : isIos() && !isHomeScreen() ? 'where' : 'confirm')
  const [text, setText] = useState('')
  const [offer, setOffer] = useState<Offer | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<boolean | 'failed'>(false)

  const closed = useRef(false)
  const close = () => {
    closed.current = true
    if (offer) void engine.dropJoin()
    setJoining(null)
  }
  const work = async (fn: () => Promise<void>) => {
    setBusy(true)
    setProblem(null)
    try {
      await fn()
    } catch (e) {
      setProblem(e instanceof LinkProblem ? e.why : 'unreachable')
    }
    setBusy(false)
  }
  const done = () => {
    setJoining(null)
    showToast({ message: 'Linked. Both now show the same plan.', duration: 5000 })
  }
  const finish = (choice: 'theirs' | 'mine') => work(async () => {
    await engine.finishJoin(choice)
    done()
  })
  const join = (with_: Slip) => work(async () => {
    const got = await engine.join(with_)
    // "Not now" while it was still asking.
    if (closed.current) return engine.dropJoin()
    if (got.choose) {
      setOffer(got)
      setStep('choose')
    } else {
      await engine.finishJoin('theirs')
      done()
    }
  })

  const wrong = problem && <p className="mt-3 text-sm text-red-600 dark:text-red-400" role="alert">{PROBLEM[problem]}</p>

  if (!able) {
    return <Dialog label="Can't link here" onClose={close}><p className={`${small} mt-2`}>This browser is too old to link. Open the planner in a newer one, or use a backup file.</p></Dialog>
  }
  if (step === 'where') {
    return (
      <Dialog label="Where do you open the planner?" onClose={close}>
        <p className={`${small} mt-2`}>Your home screen and this browser each keep their own plan.</p>
        <div className="mt-5 grid gap-2.5">
          <button className={primary} onClick={() => setStep('copy')}>From my home screen</button>
          <button className={quiet} onClick={() => setStep('confirm')}>In this browser</button>
        </div>
      </Dialog>
    )
  }
  if (step === 'copy' && slip) {
    return (
      <Dialog label="Link your home screen planner" onClose={close}>
        {copied === 'failed' ? <p className="mt-4 text-center font-semibold select-all break-all">{slip.secret}</p> : (
          <button className={`${copied ? quiet : primary} mt-4 w-full`} onClick={() => void navigator.clipboard.writeText(slip.secret).then(() => setCopied(true), () => setCopied('failed'))}>
            {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}{copied ? 'Copied' : 'Copy the code'}
          </button>
        )}
        <ol className="mt-5 space-y-2 text-sm leading-relaxed list-decimal pl-5">
          <li>Open the planner from your home screen.</li>
          <li>Tap "I have a code". It's on the first screen, or in Settings, Devices.</li>
          <li>Tap Paste.</li>
        </ol>
        <p className={`${small} mt-4`}>The code works for 10 minutes.</p>
        <button className={`${plain} mt-1 -mb-2 -ml-2`} onClick={() => setStep('where')}>Back</button>
      </Dialog>
    )
  }
  if (step === 'type') {
    const read = readCode(text)
    const go = () => { if (read) { setSlip(read); void join(read) } }
    // The Paste button is the answer: a good code links at once.
    const paste = (got: string) => {
      const good = readCode(got)
      setText(got)
      setProblem(null)
      if (good) { setSlip(good); void join(good) }
    }
    return (
      <Dialog label="Enter the code" onClose={close}>
        <p className={`${small} mt-2`}>On your other device, open Settings, Devices and choose to link this one. Both will show the same plan.</p>
        <form onSubmit={(e) => { e.preventDefault(); go() }}>
          <input value={text} onChange={(e) => { setText(e.target.value); setProblem(null) }} aria-label="Code" placeholder="ABCDE 12345" autoFocus={!isPhone()}
            autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} maxLength={200}
            className="mt-4 w-full min-h-12 px-4 text-center text-xl font-semibold tracking-[0.12em] placeholder:font-normal placeholder:text-gray-500 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500" />
          {wrong}
          <div className="mt-4 grid grid-cols-2 gap-2.5">
            {typeof navigator.clipboard?.readText === 'function'
              ? <button type="button" className={quiet} onClick={() => void navigator.clipboard.readText().then(paste, () => {})}>Paste</button>
              : <button type="button" className={quiet} onClick={close}>Cancel</button>}
            <button type="submit" className={primary} disabled={!read || busy}>{busy ? 'Linking' : 'Link'}</button>
          </div>
        </form>
        <p className={`${small} mt-4`}>Only use a code from your own device.</p>
      </Dialog>
    )
  }
  if (step === 'choose' && offer) {
    return (
      <Dialog label="Which plan do you want on both?" onClose={close}>
        <div className="mt-4 grid gap-2.5">
          <Choice title={`The one from your ${offer.from}`} text={describePlan(offer.theirs)} busy={busy} onClick={() => void finish('theirs')} />
          {state && <Choice title={`The one on this ${here()}`} text={describePlan(state)} busy={busy} onClick={() => void finish('mine')} />}
        </div>
        {wrong}
        <p className={`${small} mt-4`}>The other one is saved on this {here()}, in Settings, Devices.</p>
      </Dialog>
    )
  }
  return (
    <Dialog label={`Show your plan on this ${here()}?`} onClose={close}>
      <p className={`${small} mt-2`}>Both devices will show the same plan. Only go on if this code is from your own device.</p>
      {wrong}
      <div className="mt-5 grid gap-2.5">
        <button className={primary} disabled={busy || !slip} onClick={() => slip && void join(slip)}>{busy ? 'Linking' : `Link this ${here()}`}</button>
        <button className={quiet} onClick={close}>Not now</button>
      </div>
    </Dialog>
  )
}

function Choice({ title, text, busy, onClick }: { title: string; text: string; busy: boolean; onClick: () => void }) {
  return (
    <button disabled={busy} onClick={onClick}
      className="w-full text-left rounded-xl px-4 py-3 border border-gray-200 dark:border-gray-700/60 bg-gray-50 dark:bg-gray-800/60 hover:border-blue-500 transition-colors disabled:opacity-50">
      <span className="block text-sm font-semibold">{title}</span>
      <span className="block text-sm text-gray-600 dark:text-gray-400">{text}</span>
    </button>
  )
}
