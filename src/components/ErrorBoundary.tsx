import { Component, type ReactNode } from 'react'
import { loadState, buildBackupJson, backupFilename, markExported } from '../lib/storage'

type Props = { children: ReactNode }
type State = { error: Error | null }

/**
 * Top-level safety net. A render error anywhere in the tree would otherwise
 * white-screen the whole app — and because this app is local-first, the user's
 * data is sitting in localStorage with no way to reach it. This boundary shows
 * a recovery screen with a one-click backup export (read straight from
 * localStorage, independent of React state) plus a reload.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: unknown) {
    // Surfaced in the console for debugging; no remote logging (privacy/local-first).
    console.error('Schedule Planner crashed:', error, info)
  }

  handleExport = () => {
    try {
      const state = loadState()
      if (!state) return
      const blob = new Blob([buildBackupJson(state)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = backupFilename()
      a.click()
      URL.revokeObjectURL(url)
      markExported()
    } catch {
      // Best-effort — if even this fails the raw data is still in localStorage.
    }
  }

  render() {
    if (!this.state.error) return this.props.children

    const hasBackup = (() => {
      try {
        return loadState() !== null
      } catch {
        return false
      }
    })()

    return (
      <div className="min-h-dvh flex items-center justify-center p-5">
        <div className="max-w-md w-full">
          <h1 className="font-semibold text-2xl">Something went wrong</h1>
          <p className="text-base text-gray-500 dark:text-gray-400 mt-2 leading-relaxed">
            Your plan is still saved on this device. Download a backup first, then reload.
          </p>
          <div className="flex flex-col sm:flex-row gap-2 mt-5">
            <button
              onClick={this.handleExport}
              disabled={!hasBackup}
              className="flex-1 px-4 py-2 min-h-13 rounded-xl text-base font-semibold bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Download backup
            </button>
            <button
              onClick={() => window.location.reload()}
              className="flex-1 px-4 py-2 min-h-13 rounded-xl text-base font-semibold border border-gray-200 dark:border-gray-700/60"
            >
              Reload
            </button>
          </div>
        </div>
      </div>
    )
  }
}
