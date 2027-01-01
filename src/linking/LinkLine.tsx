import { useState } from 'react'
import { X } from 'lucide-react'
import { useAppState } from '../context'
import { lineClosed } from './store'
import { plain } from './ui'
import { useLink } from './useLinking'
import { isPhone } from './words'

/** One line for a computer that was never linked. Closed once, it stays away. */
export function LinkLine({ onOpen }: { onOpen: () => void }) {
  const link = useLink()
  const { isDemo } = useAppState()
  const [closed, setClosed] = useState(lineClosed.get)
  if (!link?.able || closed || isDemo || isPhone() || link.view.linked) return null
  return (
    <div className="flex items-center justify-between gap-3 text-sm text-gray-500 dark:text-gray-400">
      <span>Want this plan on your phone too? <button className={`${plain} sm:min-h-0!`} onClick={onOpen}>Link it</button></span>
      <button aria-label="Close" className="w-9 h-7 -my-1 max-sm:w-11 max-sm:h-11 max-sm:my-0 max-sm:-mr-3 flex items-center justify-center text-gray-500 hover:text-gray-300" onClick={() => { lineClosed.set(); setClosed(true) }}><X className="w-4 h-4" /></button>
    </div>
  )
}
