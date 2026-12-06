import { backupFilename, buildBackupJson, validateImportedState } from '../lib/storage'
import { showToast } from '../lib/toastBus'
import { MOVE_NOTICE_KEY } from './merge'

/** When a move kept a second copy of a planner (because the copy already at
 *  the permanent address was newer, or because an older one was replaced),
 *  tell the user once and offer that copy as a backup file. The copy itself
 *  stays in browser storage either way. */
export function showMoveNoticeOnce(): void {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(MOVE_NOTICE_KEY)
    if (raw === null) return
    localStorage.removeItem(MOVE_NOTICE_KEY)
  } catch {
    return
  }
  let copyKey: string | null = null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && typeof (parsed as { copyKey?: unknown }).copyKey === 'string') {
      copyKey = (parsed as { copyKey: string }).copyKey
    }
  } catch {
    return
  }
  if (!copyKey) return
  const key = copyKey
  showToast({
    message: 'Your planner moved to its permanent address. We also kept a second copy that was not the newest one.',
    duration: 20_000,
    action: {
      label: 'Download that copy',
      onClick: () => {
        try {
          const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
          if (!validateImportedState(parsed)) return
          const url = URL.createObjectURL(new Blob([buildBackupJson(parsed)], { type: 'application/json' }))
          const a = document.createElement('a')
          a.href = url
          a.download = backupFilename().replace('.json', '-second-copy.json')
          a.click()
          setTimeout(() => URL.revokeObjectURL(url), 1000)
        } catch {
          /* the copy stays in storage */
        }
      },
    },
  })
}
