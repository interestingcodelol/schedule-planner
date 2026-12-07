import { Component, Suspense, lazy, useState, type ReactNode } from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { LazyPanelBoundary } from '../LazyPanelBoundary'
import { isChunkLoadError } from '../../lib/chunkLoadError'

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

  it('shows a notice for a failed download; dismissing closes the panel; reopening shows the notice again (Reload recovers)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // A real lazy panel whose download fails once and would succeed after.
    const load = vi
      .fn<() => Promise<{ default: () => ReactNode }>>()
      .mockRejectedValueOnce(
        new TypeError('Failed to fetch dynamically imported module: /assets/p.js'),
      )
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
    expect(screen.queryByRole('alert')).toBeNull()
    // React.lazy keeps the failure, so reopening shows the notice again.
    fireEvent.click(screen.getByRole('button', { name: 'open' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByText('panel loaded')).toBeNull()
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
