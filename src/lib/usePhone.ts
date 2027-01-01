import { useSyncExternalStore } from 'react'

const QUERY = '(max-width: 639px)'

/** True on a phone-sized screen, and kept true or false as the window changes. */
export function usePhone(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia?.(QUERY)
      media?.addEventListener('change', changed)
      return () => media?.removeEventListener('change', changed)
    },
    () => window.matchMedia?.(QUERY).matches ?? false,
    () => false,
  )
}

/** The same, asked once. */
export const phoneNow = () => window.matchMedia?.(QUERY).matches ?? false
