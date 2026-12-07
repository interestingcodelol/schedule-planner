/** The bridge: what the previous address serves once the planner has a
 *  permanent address. It only ever READS the planner's data here (the one
 *  thing it writes is a small note recording that a move was confirmed), hands
 *  that data to the permanent address, waits for a verified receipt, and then
 *  sends the visitor to the same page there. */
import { backupFilename, buildBackupJson } from '../lib/storage'
import { SOURCE_BASE, TARGET_BASE, TARGET_ORIGIN, RECEIVER_PATH, isTargetOrigin } from './config'
import {
  MOVED_OUT_KEY,
  canonicalJson,
  countEntries,
  hasRecoveryCopies,
  resolveSnapshot,
  sha256Hex,
  targetUrl,
  type Snapshot,
} from './merge'
import { isAck, isError, isReady, newNonce, type OfferMessage } from './protocol'
import { readLocalEntries, readSnapshot } from './snapshotIo'
import { downloadText, mountCard, paragraph, setStatus } from './ui'

const ANSWER_TIMEOUT_MS = 20_000
const MAX_ROUNDS = 3

function destination(): string {
  return targetUrl(window.location, SOURCE_BASE, TARGET_ORIGIN, TARGET_BASE)
}

function go(): void {
  window.location.replace(destination())
}

type Prepared = { snapshot: Snapshot; payload: string; hash: string }

async function prepare(): Promise<Prepared> {
  let snapshot: Snapshot
  try {
    snapshot = await readSnapshot(true)
  } catch {
    // IndexedDB failed, but the app treats it as optional and keeps a full
    // copy of the planner in localStorage, so move that. This throws only
    // when localStorage itself is blocked.
    snapshot = { format: 'schedule-planner-move', v: 1, local: readLocalEntries(), idb: {} }
  }
  const payload = canonicalJson(snapshot)
  return { snapshot, payload, hash: await sha256Hex(payload) }
}

function movedOutHash(): string | null {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(MOVED_OUT_KEY) ?? 'null')
    return parsed && typeof parsed === 'object' && typeof (parsed as { hash?: unknown }).hash === 'string'
      ? (parsed as { hash: string }).hash
      : null
  } catch {
    return null
  }
}

function recordMoved(hash: string, outcome: string): void {
  try {
    localStorage.setItem(MOVED_OUT_KEY, JSON.stringify({ hash, outcome, at: new Date().toISOString() }))
  } catch {
    // Not fatal: the next visit offers the move again and the permanent
    // address recognises the same data, so nothing is duplicated.
  }
}

async function start(): Promise<void> {
  // A bridge build served on the permanent address by mistake would send
  // every visitor to itself forever. Stop instead.
  if (isTargetOrigin(window.location.origin)) {
    const { card } = mountCard('Schedule Planner')
    card.dataset.testid = 'bridge-misplaced'
    paragraph(card, 'This page is being updated. Please try again in a few minutes.')
    return
  }

  // Browser storage partitioning hides the planner's data from embedded
  // frames, so the move runs only as the top-level page.
  if (window.top !== window.self) {
    const { card } = mountCard('Schedule Planner has moved')
    const a = document.createElement('a')
    a.href = destination()
    a.target = '_top'
    a.rel = 'noopener'
    a.textContent = 'Open Schedule Planner'
    card.insertBefore(a, card.querySelector('.status'))
    return
  }

  let prepared: Prepared
  try {
    prepared = await prepare()
  } catch {
    // Storage unreadable here (blocked, or private mode). Nothing can be
    // moved; the planner itself works at the permanent address.
    go()
    return
  }
  const resolved = resolveSnapshot(prepared.snapshot)
  // After a reset there is no live planner, but the app may still hold
  // recovery copies of earlier ones. Those move too, never left behind.
  const onlyCopies = resolved.kind === 'none' && hasRecoveryCopies(prepared.snapshot)
  if (resolved.kind === 'none' && !onlyCopies) return go()
  if (movedOutHash() === prepared.hash) return go()

  const { card, status } = mountCard('Schedule Planner has a permanent address')
  paragraph(card, onlyCopies
    ? 'This browser still holds saved copies of an earlier planner. Move them to the new address in one step. They go straight from this tab to the new one and are never uploaded anywhere.'
    : 'Your planner is saved in this browser. Move it to the new address in one step. It goes straight from this tab to the new one and is never uploaded anywhere.')
  const actions = document.createElement('div')
  actions.className = 'actions'
  const moveBtn = document.createElement('button')
  moveBtn.className = 'primary'
  moveBtn.type = 'button'
  moveBtn.textContent = 'Move my planner'
  moveBtn.dataset.testid = 'move-button'
  const backupBtn = document.createElement('button')
  backupBtn.className = 'link'
  backupBtn.type = 'button'
  backupBtn.textContent = 'Download a backup instead'
  backupBtn.dataset.testid = 'move-backup'
  actions.append(moveBtn, backupBtn)
  card.insertBefore(actions, status)
  moveBtn.focus()

  backupBtn.addEventListener('click', () => {
    if (resolved.kind === 'state') downloadText(backupFilename(), buildBackupJson(resolved.state))
    else downloadText(`schedule-planner-raw-copy-${new Date().toISOString().slice(0, 10)}.json`, prepared.payload)
  })

  let busy = false
  moveBtn.addEventListener('click', () => {
    if (busy) return
    busy = true
    moveBtn.disabled = true
    setStatus(status, 'Moving your planner…', 'busy')
    move().then(
      (outcome) => {
        recordMoved(outcome.hash, outcome.outcome)
        setStatus(status, 'Moved. Opening your planner…', 'done')
        go()
      },
      (err: unknown) => {
        busy = false
        moveBtn.disabled = false
        moveBtn.textContent = 'Try again'
        const message = err instanceof Error ? err.message : 'The move did not finish.'
        setStatus(status, `${message} Your planner is still saved here.`, 'error')
      },
    )
  })
}

/** One move: open the receiver, send the snapshot, check the receipt. If the
 *  data here changed while it was in flight (another open tab saved), send
 *  the new snapshot too, so the receipt always matches what is here now. */
function move(): Promise<{ hash: string; outcome: string }> {
  return new Promise((resolve, reject) => {
    const nonce = newNonce()
    const popup = window.open(`${TARGET_ORIGIN}${RECEIVER_PATH}#nonce=${nonce}`, 'sp-move', 'popup,width=480,height=360')
    if (!popup) {
      reject(new Error('Your browser blocked the window that carries your planner over. Allow pop-ups for this page, then try again.'))
      return
    }
    let sent: Prepared | null = null
    let rounds = 0
    let settled = false
    let timer = 0

    const finish = (err: Error | null, value?: { hash: string; outcome: string }) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      window.clearInterval(closedPoll)
      window.removeEventListener('message', onMessage)
      if (err) {
        try { popup.close() } catch { /* already closed */ }
        reject(err)
      } else resolve(value!)
    }
    const armTimeout = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => finish(new Error('The new address did not answer.')), ANSWER_TIMEOUT_MS)
    }
    const send = async () => {
      rounds++
      if (rounds > MAX_ROUNDS) return finish(new Error('Your planner kept changing while it was being moved. Close other planner tabs, then try again.'))
      sent = await prepare()
      const offer: OfferMessage = {
        type: 'sp-move:offer',
        nonce,
        payload: sent.payload,
        hash: sent.hash,
        counts: countEntries(sent.snapshot),
      }
      armTimeout()
      // targetOrigin pins delivery to the permanent address: if the window
      // was navigated anywhere else, the browser drops the message.
      popup.postMessage(offer, TARGET_ORIGIN)
    }
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== TARGET_ORIGIN || event.source !== popup) return
      const data: unknown = event.data
      if (isReady(data, nonce)) {
        if (!sent) send().catch(() => finish(new Error('Your planner could not be read in this browser.')))
        return
      }
      if (isError(data, nonce)) return finish(new Error(data.message))
      if (isAck(data, nonce) && sent) {
        const expected = countEntries(sent.snapshot)
        if (data.hash !== sent.hash || data.counts.local !== expected.local || data.counts.idb !== expected.idb) {
          return finish(new Error('The receipt from the new address did not match.'))
        }
        const confirmed = sent
        prepare().then((now) => {
          if (now.hash !== confirmed.hash) {
            send().catch(() => finish(new Error('Your planner could not be read in this browser.')))
            return
          }
          popup.postMessage({ type: 'sp-move:done', nonce }, TARGET_ORIGIN)
          finish(null, { hash: confirmed.hash, outcome: data.outcome })
        }, () => finish(new Error('Your planner could not be re-checked in this browser.')))
      }
    }
    const closedPoll = window.setInterval(() => {
      if (popup.closed) finish(new Error('The moving window was closed before it finished.'))
    }, 500)
    window.addEventListener('message', onMessage)
    armTimeout()
  })
}

void start()
