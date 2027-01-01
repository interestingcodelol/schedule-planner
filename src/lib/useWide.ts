import { useSyncExternalStore } from 'react'

const useMedia = (media: string) =>
  useSyncExternalStore(
    (f) => {
      const q = window.matchMedia?.(media)
      q?.addEventListener('change', f)
      return () => q?.removeEventListener('change', f)
    },
    () => window.matchMedia?.(media)?.matches ?? false,
    () => false,
  )
/** Room for the calendar beside the answer. Below it, the phone's screen. */
export const useWide = () => useMedia('(min-width: 64rem)')
/** Room for everything about the month on one line. */
export const useRoomy = () => useMedia('(min-width: 90rem)')
/** The smallest phones, where a few words have to be shorter. */
export const useSmall = () => useMedia('(max-width: 359px)')
