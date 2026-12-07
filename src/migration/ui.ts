/** Tiny DOM helpers for the bridge and receiver pages. They deliberately do
 *  not load the planner app, React or any stylesheet beyond this, so the
 *  pages are small and start instantly. */

/** Injected as one <style> element. The Content-Security-Policy allows it by
 *  its SHA-256 (public/_headers on the permanent address, a <meta> policy in
 *  the bridge build), so editing this text means updating that hash;
 *  `src/migration/__tests__/headers.test.ts` fails until both match. */
export const MOVE_PAGE_CSS = `
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
  padding: 16px; background: #0b1120; color: #e2e8f0;
  font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
.card { width: 100%; max-width: 440px; background: #111a2e; border: 1px solid #1e293b;
  border-radius: 12px; padding: 24px; }
h1 { font-size: 1.125rem; font-weight: 600; margin: 0 0 8px; }
p { margin: 0 0 16px; color: #94a3b8; }
.actions { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
button.primary { appearance: none; border: 0; border-radius: 8px; padding: 10px 16px; font: inherit;
  font-weight: 600; background: #0ea5e9; color: #04111d; cursor: pointer; }
button.primary:focus-visible, button.link:focus-visible, a:focus-visible { outline: 2px solid #7dd3fc; outline-offset: 2px; }
button.primary[disabled] { opacity: .6; cursor: progress; }
button.link { appearance: none; border: 0; background: none; padding: 0; font: inherit; color: #7dd3fc;
  text-decoration: underline; cursor: pointer; }
a { color: #7dd3fc; }
.status { margin-top: 16px; min-height: 1.5em; color: #cbd5e1; }
.status.error { color: #fca5a5; }
`

export function mountCard(title: string): { card: HTMLElement; status: HTMLElement } {
  const style = document.createElement('style')
  style.textContent = MOVE_PAGE_CSS
  document.head.appendChild(style)
  const root = document.getElementById('root') ?? document.body
  root.replaceChildren()
  const card = document.createElement('main')
  card.className = 'card'
  const h1 = document.createElement('h1')
  h1.textContent = title
  card.appendChild(h1)
  const status = document.createElement('div')
  status.className = 'status'
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  status.dataset.testid = 'move-status'
  root.appendChild(card)
  card.appendChild(status)
  return { card, status }
}

export function paragraph(card: HTMLElement, text: string): HTMLParagraphElement {
  const p = document.createElement('p')
  p.textContent = text
  card.insertBefore(p, card.querySelector('.status'))
  return p
}

export function setStatus(status: HTMLElement, text: string, state: 'idle' | 'busy' | 'done' | 'error'): void {
  status.textContent = text
  status.classList.toggle('error', state === 'error')
  status.dataset.state = state
}

export function downloadText(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
