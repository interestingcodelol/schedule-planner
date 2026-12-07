import { Component, type ReactNode } from 'react'

type Props = { children: ReactNode }
type State = { failed: boolean }

/**
 * Wraps panels whose code is fetched on demand (settings, chat, tour, What's
 * New, the day editor). If that fetch fails, for example because the network
 * dropped after the page loaded, only this small notice appears; the planner
 * itself stays usable instead of falling through to the app-wide crash
 * screen. Nothing is lost: the panel never opened.
 */
export class LazyPanelBoundary extends Component<Props, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  componentDidCatch(error: Error) {
    console.error('A planner panel could not be loaded:', error)
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div
        role="alert"
        className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 w-[min(92vw,26rem)] glass-card rounded-xl p-4 text-sm flex items-center justify-between gap-3"
      >
        <span>This part of the planner could not load. Your data is safe.</span>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="shrink-0 rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300"
        >
          Reload
        </button>
      </div>
    )
  }
}
