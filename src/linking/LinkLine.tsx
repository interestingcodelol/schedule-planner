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
    <div className="max-sm:hidden ml-auto flex items-center gap-1">
      <span>Want this plan on your phone too? <button className={`${plain} min-h-0! text-xs!`} onClick={onOpen}>Link it</button></span>
      <button aria-label="Close" className="w-9 h-8 -my-2 -mr-2 flex items-center justify-center text-gray-500 hover:text-gray-300" onClick={() => { lineClosed.set(); setClosed(true) }}><X className="w-4 h-4" /></button>
    </div>
  )
}
