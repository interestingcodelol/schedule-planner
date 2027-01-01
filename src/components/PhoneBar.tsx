import { useEffect, useState } from 'react'
import { CalendarDays, CalendarPlus, Clock, List } from 'lucide-react'
import { UpcomingMenu } from './UpcomingMenu'

const PLACES = [
  { id: 'status-cards', label: 'Hours', icon: Clock },
  { id: 'calendar', label: 'Calendar', icon: CalendarDays },
  { id: 'planner', label: 'Plan', icon: CalendarPlus },
] as const

const place = (id: string) => document.querySelector<HTMLElement>(`[data-tour="${id}"]`)

const ITEM =
  'flex-1 h-14 flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors'
const HERE = 'text-blue-600 dark:text-blue-400'
const ELSEWHERE = 'text-gray-500 dark:text-gray-400 active:text-gray-900 dark:active:text-white'

/** The main places of the page, within reach of a thumb. Phones only. */
export function PhoneBar() {
  const [here, setHere] = useState<string>('status-cards')

  useEffect(() => {
    const update = () => {
      // The place that fills the upper part of the screen is where you are.
      const line = window.innerHeight * 0.4
      const passed = PLACES.filter((p) => (place(p.id)?.getBoundingClientRect().top ?? line) < line)
      setHere(passed.at(-1)?.id ?? 'status-cards')
    }
    update()
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [])

  const go = (id: string) => {
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const top = id === 'status-cards' ? 0 : (place(id)?.getBoundingClientRect().top ?? 0) + window.scrollY - 12
    window.scrollTo({ top, behavior: still ? 'auto' : 'smooth' })
  }

  return (
    <nav
      aria-label="Main places"
      data-tour="bar"
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-[#0a0b0f] pb-[env(safe-area-inset-bottom)]"
    >
      {PLACES.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          onClick={() => go(id)}
          aria-current={here === id ? 'true' : undefined}
          className={`${ITEM} ${here === id ? HERE : ELSEWHERE}`}
        >
          <Icon className="w-5 h-5" aria-hidden />
          {label}
        </button>
      ))}
      <UpcomingMenu
        className="flex-1 flex"
        renderTrigger={({ toggle, open }) => (
          <button
            onClick={toggle}
            aria-expanded={open}
            aria-label="View upcoming events"
            className={`${ITEM} ${open ? HERE : ELSEWHERE}`}
          >
            <List className="w-5 h-5" aria-hidden />
            Upcoming
          </button>
        )}
      />
    </nav>
  )
}
