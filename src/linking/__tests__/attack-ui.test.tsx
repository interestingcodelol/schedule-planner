import { plan } from './kit'
import { act as settle, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { AppState } from '../../lib/types'
import type { LinkEngine, Offer } from '../engine'
import { JoinScreen } from '../JoinScreen'
import { LinkingContext, type Linking } from '../useLinking'

function show(join: () => Promise<Offer>, state: AppState | null) {
  const engine = { join: vi.fn(join), finishJoin: vi.fn(async () => {}), dropJoin: vi.fn(async () => {}) }
  const setJoining = vi.fn()
  const value = { engine: engine as unknown as LinkEngine, view: {}, able: true, joining: { kind: 'scanned', secret: 'A'.repeat(22) }, setJoining } as unknown as Linking
  const ui = render(<LinkingContext.Provider value={value}><JoinScreen state={state} /></LinkingContext.Provider>)
  return { engine, setJoining, ui }
}

it('U1 "Not now" while it says Linking: the device is not linked', async () => {
  let answer: (o: Offer) => void = () => {}
  const { engine, setJoining, ui } = show(() => new Promise((r) => { answer = r }), null)
  fireEvent.click(screen.getByRole('button', { name: /^Link this/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
  expect(setJoining).toHaveBeenCalledWith(null)
  ui.unmount()
  await settle(async () => answer({ from: 'x', theirs: plan(), mine: null, choose: false }))
  expect(engine.finishJoin).not.toHaveBeenCalled()
})
it('U2 "Not now" while it says Linking, own plan on the device: the pass is handed back', async () => {
  let answer: (o: Offer) => void = () => {}
  const { engine, ui } = show(() => new Promise((r) => { answer = r }), plan())
  fireEvent.click(screen.getByRole('button', { name: /^Link this/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
  ui.unmount()
  await settle(async () => answer({ from: 'x', theirs: plan(), mine: plan(), choose: true }))
  expect(engine.dropJoin).toHaveBeenCalled()
})
it('U3 the page of a link opened by someone else says nothing happened yet: no call before a press', () => {
  const { engine } = show(async () => { throw new Error() }, plan())
  expect(engine.join).not.toHaveBeenCalled()
})
