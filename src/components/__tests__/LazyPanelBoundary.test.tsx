import { Component, Suspense, lazy, useState, type ReactNode } from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { LazyPanelBoundary } from '../LazyPanelBoundary'
import { isChunkLoadError } from '../../lib/chunkLoadError'
import { lazyWithRetry } from '../../lib/lazyWithRetry'

afterEach(cleanup)

function Throws({ message }: { message: string }): ReactNode {
  throw new Error(message)
}

class Outer extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render() {
    return this.state.error ? <p>outer caught: {this.state.error.message}</p> : this.props.children
  }
}

describe('LazyPanelBoundary', () => {
  it('recognises the download errors browsers raise for on-demand code', () => {
    expect(
      isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /assets/x.js')),
    ).toBe(true)
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module'))).toBe(true)
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true)
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/x.css'))).toBe(true)
    expect(
      isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'map')")),
    ).toBe(false)
  })

  it('shows a notice for a failed download; dismissing closes the panel and reopening downloads again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // A real lazy panel whose download fails while "offline" and works once
    // the connection is back. (React may itself re-render once after an
    // error, so the count of attempts while offline is not pinned.)
    let online = false
    const load = vi.fn(async (): Promise<{ default: () => ReactNode }> => {
      if (!online) throw new TypeError('Failed to fetch dynamically imported module: /assets/p.js')
      return { default: () => <p>panel loaded</p> }
    })
    const Panel = lazyWithRetry(load)
    function Host() {
      const [open, setOpen] = useState(true)
      return (
        <>
          <button onClick={() => setOpen(true)}>open</button>
          <LazyPanelBoundary resetKey={open} onDismiss={() => setOpen(false)}>
            <Suspense fallback={null}>{open && <Panel />}</Suspense>
          </LazyPanelBoundary>
        </>
      )
    }
    render(<Host />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alert')).toBeNull()
    const attemptsOffline = load.mock.calls.length
    online = true
    fireEvent.click(screen.getByRole('button', { name: 'open' }))
    expect(await screen.findByText('panel loaded')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(load.mock.calls.length).toBe(attemptsOffline + 1)
  })

  it('React.lazy alone would not retry, which is why panels use lazyWithRetry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const load = vi
      .fn<() => Promise<{ default: () => ReactNode }>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
      .mockResolvedValue({ default: () => <p>panel loaded</p> })
    const Panel = lazy(load)
    function Host() {
      const [open, setOpen] = useState(true)
      return (
        <>
          <button onClick={() => setOpen(true)}>open</button>
          <LazyPanelBoundary resetKey={open} onDismiss={() => setOpen(false)}>
            <Suspense fallback={null}>{open && <Panel />}</Suspense>
          </LazyPanelBoundary>
        </>
      )
    }
    render(<Host />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    fireEvent.click(screen.getByRole('button', { name: 'open' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('passes any other error on to the boundary above it', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <Outer>
        <LazyPanelBoundary>
          <Throws message="a real bug" />
        </LazyPanelBoundary>
      </Outer>,
    )
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('outer caught: a real bug')).toBeTruthy()
  })
})
