/** The receiver window on the permanent address. The bridge on the previous
 *  address opens it, hands over the planner, and closes it once the receipt
 *  is confirmed. It accepts data only from the previous address's exact
 *  origin, only from the window that opened it, and only for this move's
 *  one-time nonce. */
import { SOURCE_ORIGIN, TARGET_BASE } from './config'
import { acceptSnapshot, MoveRejected } from './receiver'
import { isDone, isNonce, isOffer, type AckMessage, type ErrorMessage } from './protocol'
import { mountCard, paragraph, setStatus } from './ui'

function start(): void {
  const nonce = new URLSearchParams(window.location.hash.slice(1)).get('nonce')
  // Keep the nonce out of history once read.
  history.replaceState(null, '', window.location.pathname)
  const { card, status } = mountCard('Moving your planner')
  const opener = window.opener as Window | null

  if (!opener || !isNonce(nonce) || window.top !== window.self) {
    paragraph(card, 'There is nothing to move in this window.')
    const a = document.createElement('a')
    a.href = TARGET_BASE
    a.textContent = 'Open Schedule Planner'
    card.insertBefore(a, status)
    return
  }

  paragraph(card, 'This window closes by itself in a moment.')
  setStatus(status, 'Waiting for your planner…', 'busy')
  let working = false

  const onMessage = (event: MessageEvent) => {
    if (event.origin !== SOURCE_ORIGIN || event.source !== opener) return
    const data: unknown = event.data
    if (isDone(data, nonce)) {
      setStatus(status, 'Done. You can close this window.', 'done')
      window.removeEventListener('message', onMessage)
      window.clearInterval(readyTimer)
      window.close()
      return
    }
    if (!isOffer(data, nonce) || working) return
    working = true
    window.clearInterval(readyTimer)
    setStatus(status, 'Saving your planner…', 'busy')
    acceptSnapshot(data.payload, data.hash).then(
      ({ outcome, counts }) => {
        working = false
        // `counts` come from the safety copy as read back here, never from
        // the offer, so the bridge's check compares two independent counts.
        const ack: AckMessage = { type: 'sp-move:ack', nonce, hash: data.hash, counts, outcome, verified: true }
        opener.postMessage(ack, SOURCE_ORIGIN)
        setStatus(status, 'Saved. Finishing…', 'done')
      },
      (err: unknown) => {
        working = false
        const message = err instanceof MoveRejected ? err.message : 'The new address could not save your planner.'
        const reply: ErrorMessage = { type: 'sp-move:error', nonce, message }
        opener.postMessage(reply, SOURCE_ORIGIN)
        setStatus(status, message, 'error')
      },
    )
  }
  window.addEventListener('message', onMessage)

  // Announce readiness until the offer arrives. targetOrigin means a window
  // opened by anyone other than the previous address never hears this.
  const ready = () => opener.postMessage({ type: 'sp-move:ready', nonce }, SOURCE_ORIGIN)
  ready()
  let tries = 0
  const readyTimer = window.setInterval(() => {
    if (++tries > 40) return window.clearInterval(readyTimer)
    ready()
  }, 500)
}

start()
