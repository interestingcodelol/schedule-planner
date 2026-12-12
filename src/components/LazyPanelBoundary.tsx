import { Component, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { isChunkLoadError } from '../lib/chunkLoadError'

type Props = {
  children: ReactNode
  /** Called when the notice is dismissed; close the panel here. */
  onDismiss?: () => void
  /** When this value changes (the panel is closed or opened again), the
   *  boundary clears its notice. It does not re-download the code: React.lazy
   *  and the browser both remember a failed download for the rest of the
   *  visit, so the notice's Reload button is the way back. */
  resetKey?: unknown
}
type State = { error: Error | null; dismissed: boolean }

/**
 * Wraps one panel whose code is fetched on demand (settings, chat, tour,
 * What's New, the day editor). If that download fails, only a small notice
 * appears and the planner stays usable; nothing is lost because the panel
 * never opened. Any other error is passed on to the app-wide error screen,
 * which offers a backup export.
 */
export class LazyPanelBoundary extends Component<Props, State> {
  state: State = { error: null, dismissed: false }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error, dismissed: false }
  }

  componentDidCatch(error: Error) {
    if (isChunkLoadError(error)) console.error('A planner panel could not be loaded:', error)
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) {
      this.setState({ error: null, dismissed: false })
    }
  }

  dismiss = () => {
    this.setState({ dismissed: true })
    this.props.onDismiss?.()
  }

  render() {
    const { error, dismissed } = this.state
    if (!error) return this.props.children
    // Not a download failure: let the app-wide boundary handle it.
    if (!isChunkLoadError(error)) throw error
    if (dismissed) return null
    return (
      <div
        role="alert"
        className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 w-[min(92vw,26rem)] glass-card rounded-xl p-3 pl-4 text-sm flex items-center gap-3"
      >
        <span className="flex-1">This part of the planner could not load. Your data is safe.</span>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="shrink-0 rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300"
        >
          Reload
        </button>
        <button
          type="button"
          onClick={this.dismiss}
          aria-label="Dismiss"
          className="shrink-0 rounded-lg p-1.5 text-gray-400 hover:text-gray-200 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300"
        >
          <X className="w-4 h-4" aria-hidden />
        </button>
      </div>
    )
  }
}
