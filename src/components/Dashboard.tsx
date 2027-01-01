import { lazy, Suspense, useMemo, useRef, useState } from 'react'
import { Settings, ChevronDown, MessageCircle } from 'lucide-react'
import { useAppState } from '../context'
import { hasUnseenChangelog, markChangelogSeen } from '../lib/changelog'
import { nextTimeOff } from '../lib/nextTimeOff'
import { getNowInZone } from '../lib/timeUtils'
import { usePhone } from '../lib/usePhone'
import { useSteadyHeight } from '../lib/useSteadyHeight'
import { useWide } from '../lib/useWide'
import { StatusCards } from './StatusCards'
import { Insights } from './Insights'
import { CalendarView } from './CalendarView'
import { VacationPlanner } from './VacationPlanner'
import { UpcomingMenu } from './UpcomingMenu'
import { HoursChart } from './HoursChart'
import { InlineToast } from './Toast'
import { PhoneBar } from './PhoneBar'
import { LinkLine } from '../linking/LinkLine'
import { LazyPanelBoundary } from './LazyPanelBoundary'

// Lazy-loaded: not needed for first paint (a modal, the tour, and the chat
// panel), so they're code-split out of the initial bundle.
const SettingsModal = lazy(() =>
  import('./SettingsModal').then((m) => ({ default: m.SettingsModal })),
)
const GuidedTour = lazy(() => import('./GuidedTour').then((m) => ({ default: m.GuidedTour })))
const ChatAssistant = lazy(() =>
  import('./ChatAssistant').then((m) => ({ default: m.ChatAssistant })),
)
const WhatsNew = lazy(() => import('./WhatsNew').then((m) => ({ default: m.WhatsNew })))

// One kind of button for the whole top row: no box, one icon size, 44 px to tap.
const QUIET =
  'flex items-center justify-center gap-2 min-w-11 h-11 sm:h-10 sm:px-3 rounded-lg text-sm text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800/60 transition-colors whitespace-nowrap'

export function Dashboard() {
  const phone = usePhone()
  const calendarRef = useRef<HTMLDivElement>(null)
  useSteadyHeight(calendarRef, useWide())
  const { state, setShowTour, isDemo, resetToSetup } = useAppState()
  const [showSettings, setShowSettings] = useState<false | 'profile' | 'devices'>(false)
  const [showWhatsNew, setShowWhatsNew] = useState(false)
  const [chatOpen, setChatOpen] = useState(false)
  const [changelogUnseen, setChangelogUnseen] = useState(hasUnseenChangelog)
  const todayIso = getNowInZone(state.profile.timezone || 'America/New_York').isoDate

  const openWhatsNew = () => {
    setShowWhatsNew(true)
    markChangelogSeen()
    setChangelogUnseen(false)
  }

  const timeOff = useMemo(() => nextTimeOff(state, todayIso), [state, todayIso])

  return (
    <div className="planner-dashboard flex-1 flex flex-col">
      <header className="flex items-center justify-between gap-3 pl-4 pr-2 sm:px-6 py-2 sm:py-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <h1 className="text-lg sm:text-xl font-semibold tracking-tight whitespace-nowrap">
            Schedule Planner
          </h1>
          {isDemo && (
            <button
              onClick={resetToSetup}
              className="text-sm text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white underline underline-offset-4 whitespace-nowrap transition-colors"
              title="You're viewing demo data. Click to set up with your info"
            >
              Demo
            </button>
          )}
          {!phone && (
            <UpcomingMenu
              renderTrigger={({ toggle, total, hasUnaffordable, open }) => (
                <button
                  onClick={toggle}
                  aria-expanded={open}
                  aria-label="View upcoming events"
                  className={`${QUIET} sm:ml-3`}
                >
                  <span>
                    Next time off{' '}
                    <span className="font-medium text-gray-900 dark:text-gray-100">{timeOff}</span>
                    {hasUnaffordable ? (
                      <span className="text-amber-600 dark:text-amber-400">
                        , one needs more hours
                      </span>
                    ) : (
                      total > 0 && `, ${total} coming up`
                    )}
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 transition-transform ${open ? 'rotate-180' : ''}`}
                    aria-hidden
                  />
                </button>
              )}
            />
          )}
        </div>
        <InlineToast />
        <div className="flex items-center sm:gap-1 shrink-0">
          <button
            onClick={() => setChatOpen(true)}
            className={QUIET}
            aria-label="Plan time off with the assistant"
            title="Plan time off with the assistant"
          >
            <MessageCircle className="w-5 h-5 shrink-0" aria-hidden />
            <span className="hidden sm:inline">Plan with chat</span>
          </button>
          <button
            onClick={() => setShowSettings('profile')}
            className={QUIET}
            aria-label="Open settings"
            title={changelogUnseen ? "Settings, and what's new" : 'Settings'}
            data-tour="settings"
          >
            <span className="relative">
              <Settings className="w-5 h-5" aria-hidden />
              {changelogUnseen && (
                <span
                  className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-blue-500"
                  aria-hidden
                />
              )}
            </span>
            <span className="hidden sm:inline">Settings</span>
          </button>
        </div>
      </header>

      <main className="flex-1 flex flex-col px-4 sm:px-6 pb-2 max-sm:pb-[calc(5rem+env(safe-area-inset-bottom))] gap-3">
        <div data-tour="status-cards">
          <StatusCards />
        </div>

        <Insights />

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:flex-1 lg:min-h-0">
          <div
            className="lg:col-span-8 flex flex-col lg:min-h-0"
            data-tour="calendar"
            ref={calendarRef}
          >
            <CalendarView />
          </div>
          <div className="lg:col-span-4 flex flex-col gap-3 lg:min-h-0">
            <div data-tour="planner" className="shrink-0">
              <VacationPlanner />
            </div>
            {/* Grows to fill the rest of the column so the forecast's bottom is
                flush with the calendar's bottom on lg+ (clean aligned edges). */}
            <div className="lg:flex-1 lg:min-h-0">
              <HoursChart />
            </div>
          </div>
        </div>
        <LinkLine onOpen={() => setShowSettings('devices')} />
      </main>

      {phone && <PhoneBar />}

      {/* One boundary per panel, so a panel whose code fails to download
          never takes the others down with it. */}
      <LazyPanelBoundary resetKey={chatOpen} onDismiss={() => setChatOpen(false)}>
        <Suspense fallback={null}>
          {chatOpen && <ChatAssistant onClose={() => setChatOpen(false)} />}
        </Suspense>
      </LazyPanelBoundary>
      <LazyPanelBoundary>
        <Suspense fallback={null}>
          <GuidedTour />
        </Suspense>
      </LazyPanelBoundary>
      <LazyPanelBoundary resetKey={showSettings} onDismiss={() => setShowSettings(false)}>
        <Suspense fallback={null}>
          {showSettings && (
            <SettingsModal
              first={showSettings}
              onClose={() => setShowSettings(false)}
              isNew={changelogUnseen}
              onWhatsNew={() => {
                setShowSettings(false)
                openWhatsNew()
              }}
              onTour={() => {
                setShowSettings(false)
                setShowTour(true)
              }}
            />
          )}
        </Suspense>
      </LazyPanelBoundary>
      <LazyPanelBoundary resetKey={showWhatsNew} onDismiss={() => setShowWhatsNew(false)}>
        <Suspense fallback={null}>
          {showWhatsNew && <WhatsNew onClose={() => setShowWhatsNew(false)} />}
        </Suspense>
      </LazyPanelBoundary>
    </div>
  )
}
