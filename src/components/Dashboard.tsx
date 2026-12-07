import { Suspense, useMemo, useState } from 'react'
import {
  Settings,
  HelpCircle,
  CalendarClock,
  ChevronDown,
  Sparkles,
  MessageCircle,
} from 'lucide-react'
import { parseISO, isBefore, differenceInDays } from 'date-fns'
import { useAppState } from '../context'
import { hasUnseenChangelog, markChangelogSeen } from '../lib/changelog'
import { computeHolidayDates } from '../lib/holidays'
import { getNowInZone } from '../lib/timeUtils'
import { StatusCards } from './StatusCards'
import { Insights } from './Insights'
import { CalendarView } from './CalendarView'
import { VacationPlanner } from './VacationPlanner'
import { UpcomingMenu } from './UpcomingMenu'
import { BalanceForecast } from './BalanceForecast'
import { InlineToast } from './Toast'
import { BackupNag } from './BackupNag'
import { LazyPanelBoundary } from './LazyPanelBoundary'
import { lazyWithRetry } from '../lib/lazyWithRetry'

// Lazy-loaded: not needed for first paint (a modal, the tour, and the chat
// panel), so they're code-split out of the initial bundle. A failed download
// is retried the next time the panel opens.
const SettingsModal = lazyWithRetry(() =>
  import('./SettingsModal').then((m) => ({ default: m.SettingsModal })),
)
const GuidedTour = lazyWithRetry(() =>
  import('./GuidedTour').then((m) => ({ default: m.GuidedTour })),
)
const ChatAssistant = lazyWithRetry(() =>
  import('./ChatAssistant').then((m) => ({ default: m.ChatAssistant })),
)
const WhatsNew = lazyWithRetry(() => import('./WhatsNew').then((m) => ({ default: m.WhatsNew })))

export function Dashboard() {
  const { state, setShowTour, isDemo, resetToSetup } = useAppState()
  const [showSettings, setShowSettings] = useState(false)
  const [showWhatsNew, setShowWhatsNew] = useState(false)
  const [chatOpen, setChatOpen] = useState(false)
  const [changelogUnseen, setChangelogUnseen] = useState(hasUnseenChangelog)
  const todayIso = getNowInZone(state.profile.timezone || 'America/New_York').isoDate
  const today = useMemo(() => parseISO(todayIso), [todayIso])

  const openWhatsNew = () => {
    setShowWhatsNew(true)
    markChangelogSeen()
    setChangelogUnseen(false)
  }

  // "Next time off" counts BOTH planned time off and upcoming paid holidays —
  // whichever comes first is the next day you're actually off work.
  const nextDayOff = useMemo(() => {
    const vac = state.plannedVacations
      .filter((v) => v.kind !== 'logged_past' && !isBefore(parseISO(v.endDate), today))
      .sort((a, b) => a.startDate.localeCompare(b.startDate))[0]
    // An ongoing trip is still time off today, even when it began yesterday.
    const vacDate = vac ? parseISO(vac.startDate < todayIso ? todayIso : vac.startDate) : null
    const y = today.getFullYear()
    const holDate =
      [...computeHolidayDates(state.policy, y), ...computeHolidayDates(state.policy, y + 1)]
        .filter((h) => !isBefore(h, today))
        .sort((a, b) => a.getTime() - b.getTime())[0] ?? null
    if (vacDate && holDate) return vacDate <= holDate ? vacDate : holDate
    return vacDate ?? holDate
  }, [state.plannedVacations, state.policy, today, todayIso])

  const daysUntilNext = nextDayOff ? differenceInDays(nextDayOff, today) : null

  return (
    <div className="planner-dashboard flex-1 flex flex-col">
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 sm:px-6 py-3 shrink-0">
        <div className="glass-card rounded-xl flex items-stretch min-w-0">
          <div className="flex items-center gap-2 sm:gap-3 px-3 sm:px-4 py-2 shrink-0">
            <h1 className="text-base sm:text-xl font-bold tracking-tight whitespace-nowrap shrink-0">
              <span className="gradient-text">Schedule Planner</span>
            </h1>
            {isDemo && (
              <button
                onClick={resetToSetup}
                className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-500 hover:bg-amber-500/20 font-bold transition-colors"
                title="You're viewing demo data — click to set up with your info"
              >
                Demo
              </button>
            )}
          </div>

          <div className="w-px bg-gray-200/60 dark:bg-gray-700/60 shrink-0" aria-hidden />

          <UpcomingMenu
            renderTrigger={({ toggle, total, hasUnaffordable, open }) => (
              <button
                onClick={toggle}
                aria-expanded={open}
                aria-label="View upcoming events"
                title={`View all ${total} upcoming item${total === 1 ? '' : 's'}`}
                className={`group flex items-center gap-3 pl-3 pr-3 py-2 rounded-r-xl hover:bg-blue-50/60 dark:hover:bg-blue-950/30 transition-colors min-w-0 ${
                  hasUnaffordable ? 'bg-amber-50/40 dark:bg-amber-950/15' : ''
                }`}
              >
                {daysUntilNext !== null && daysUntilNext >= 0 ? (
                  <>
                    <div className="flex items-center justify-center w-7 h-7 rounded-lg bg-blue-500/10 dark:bg-blue-400/10 shrink-0">
                      <CalendarClock className="w-3.5 h-3.5 text-blue-500" />
                    </div>
                    {/* Fixed-width column so the header doesn't reflow as the
                        relative time changes; the note now lives in the dropdown
                        only (it was the main cause of the panel resizing). */}
                    <div className="hidden sm:flex flex-col items-start leading-tight w-[88px]">
                      <span className="text-[10px] font-bold tracking-wider uppercase text-gray-400 dark:text-gray-500">
                        Next time off
                      </span>
                      <span className="text-sm font-semibold text-gray-700 dark:text-gray-200 whitespace-nowrap">
                        {daysUntilNext === 0
                          ? 'Today!'
                          : daysUntilNext === 1
                            ? 'Tomorrow'
                            : `in ${daysUntilNext} days`}
                      </span>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex items-center justify-center w-7 h-7 rounded-lg bg-gray-500/10 shrink-0">
                      <CalendarClock className="w-3.5 h-3.5 text-gray-400" />
                    </div>
                    <div className="hidden sm:flex flex-col items-start leading-tight">
                      <span className="text-[10px] font-bold tracking-wider uppercase text-gray-400 dark:text-gray-500">
                        Next time off
                      </span>
                      <span className="text-sm font-semibold text-gray-500 dark:text-gray-400">
                        Nothing planned
                      </span>
                    </div>
                  </>
                )}

                <span
                  className="hidden sm:block h-8 w-px bg-gray-200/60 dark:bg-gray-700/60 mx-1 shrink-0"
                  aria-hidden
                />

                <div className="flex items-center gap-1.5 shrink-0 relative">
                  <span className="text-[10px] font-bold tracking-wider uppercase text-gray-400 dark:text-gray-500 hidden sm:inline">
                    All
                  </span>
                  <span className="text-sm font-bold tabular-nums text-blue-600 dark:text-blue-400 px-1.5 py-0.5 rounded bg-blue-500/10 dark:bg-blue-400/10">
                    {total}
                  </span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`}
                  />
                  {hasUnaffordable && (
                    <span
                      className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-500 ring-2 ring-white dark:ring-gray-900"
                      aria-hidden
                    />
                  )}
                </div>
              </button>
            )}
          />
        </div>
        <div className="flex items-center gap-2 shrink-0" data-tour="settings">
          <BackupNag />
          <InlineToast />
          {/* Primary assistant entry point — a labeled button in the header so
              it's discoverable instead of a floating corner FAB. */}
          <button
            onClick={() => setChatOpen(true)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-sm font-medium bg-blue-600/10 text-blue-600 dark:text-blue-400 hover:bg-blue-600/20 transition-colors"
            aria-label="Plan time off with the assistant"
            title="Plan time off with the assistant"
          >
            <MessageCircle className="w-4 h-4 shrink-0" />
            <span className="hidden sm:inline">Plan with chat</span>
          </button>
          <button
            onClick={openWhatsNew}
            className="relative p-2 rounded-xl text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800/60 transition-all duration-150"
            aria-label="What's new"
            title="What's new"
          >
            <Sparkles className="w-[18px] h-[18px]" />
            {changelogUnseen && (
              <span
                className="absolute top-1 right-1 w-2 h-2 rounded-full bg-blue-500 ring-2 ring-white dark:ring-gray-900"
                aria-hidden
              />
            )}
          </button>
          <button
            onClick={() => setShowTour(true)}
            className="p-2 rounded-xl text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800/60 transition-all duration-150"
            aria-label="Show guided tour"
            title="Show guided tour"
          >
            <HelpCircle className="w-[18px] h-[18px]" />
          </button>
          <button
            onClick={() => setShowSettings(true)}
            className="p-2 rounded-xl text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800/60 transition-all duration-150"
            aria-label="Open settings"
            title="Settings"
          >
            <Settings className="w-[18px] h-[18px]" />
          </button>
        </div>
      </header>

      <main className="flex-1 flex flex-col px-4 sm:px-6 pb-2 gap-3">
        <div data-tour="status-cards">
          <StatusCards />
        </div>

        <Insights />

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:flex-1 lg:min-h-0">
          <div className="lg:col-span-8 flex flex-col lg:min-h-0" data-tour="calendar">
            <CalendarView />
          </div>
          <div className="lg:col-span-4 flex flex-col gap-3 lg:min-h-0">
            <div data-tour="planner" className="shrink-0">
              <VacationPlanner />
            </div>
            {/* Grows to fill the rest of the column so the forecast's bottom is
                flush with the calendar's bottom on lg+ (clean aligned edges). */}
            <div className="lg:flex-1 lg:min-h-0">
              <BalanceForecast />
            </div>
          </div>
        </div>
      </main>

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
          {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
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
