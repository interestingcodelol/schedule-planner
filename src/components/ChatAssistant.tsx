import { useState, useRef, useEffect } from 'react'
import { addMonths, format } from 'date-fns'
import { X, Send, CalendarPlus, RotateCcw, Maximize2, Minimize2 } from 'lucide-react'
import { useAppState } from '../context'
import { phoneNow, usePhone } from '../lib/usePhone'
import { useSheet } from '../lib/useSheet'
import { processChat, type ChatResponse } from '../lib/chatParser'
import { planAddition } from '../lib/plannedMerge'

type Message = {
  id: string
  role: 'user' | 'assistant'
  text: string
  action?: ChatResponse['action']
  actionTaken?: boolean
}

/** Months that are near, so the answer is of use whenever you ask. */
const starters = (now = new Date()) => [
  `Can I afford a week in ${format(addMonths(now, 3), 'MMMM')}?`,
  "What's my balance?",
  `Plan the first week of ${format(addMonths(now, 2), 'MMMM')}`,
  'Will I lose sick hours?',
]

export function ChatAssistant({ onClose }: { onClose: () => void }) {
  const { state, addVacation } = useAppState()
  const [STARTERS] = useState(() => starters())
  const [expanded, setExpanded] = useState(false)
  const [input, setInput] = useState('')
  const [isTyping, setIsTyping] = useState(false)
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: 'Hi! When would you like off? You can also ask me about your hours.',
    },
  ])
  const [lastContext, setLastContext] = useState<Partial<NonNullable<ChatResponse['action']>>>({})
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const phone = usePhone()
  const close = useSheet(panelRef, phone, onClose)
  const responseTimer = useRef<number | null>(null)
  const addedMessages = useRef(new Set<string>())

  useEffect(
    () => () => {
      if (responseTimer.current !== null) window.clearTimeout(responseTimer.current)
    },
    [],
  )

  useEffect(() => {
    const box = scrollRef.current
    if (!box) return
    // The answer from its first word, under your question, when it is a long one.
    const asked = [...box.querySelectorAll<HTMLElement>('[data-asked]')].pop()
    const end = box.scrollHeight - box.clientHeight
    box.scrollTop = asked ? Math.min(end, asked.offsetTop - box.offsetTop - 16) : end
  }, [messages, isTyping])

  // Focus the input on open and hand focus back to whatever opened the chat
  // when it closes, so keyboard users don't land at the top of the page.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // On a phone the keyboard would cover the suggestions, so it waits for a tap.
    if (!phoneNow()) inputRef.current?.focus()
    return () => {
      if (opener?.isConnected) opener.focus()
    }
  }, [])

  // Close on Escape for keyboard users.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [close])

  const send = (raw: string) => {
    const userText = raw.trim()
    if (!userText || responseTimer.current !== null) return

    const userMsg: Message = { id: crypto.randomUUID(), role: 'user', text: userText }

    // Enrich bare confirmations / follow-ups using the last discussed range.
    let enrichedInput = userText
    const lower = userText.toLowerCase()
    const hasDate =
      /\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|next\s+week|this\s+week/i.test(
        lower,
      )
    if (!hasDate && lastContext.startDate && lastContext.endDate) {
      const isConfirmation =
        /\b(yes|yeah|yep|sure|ok|do\s+it|add\s+it|go\s+ahead|book\s+it|plan\s+it|sounds\s+good|let.?s\s+do|confirm)\b/i.test(
          lower,
        )
      const isFollowUpQuestion =
        /\b(why|explain|tell\s+me\s+more|details|breakdown|how\s+(does|would|will)\s+(that|it)|when\s+(will|can)\s+.*\b(it|that))\b/i.test(
          lower,
        )
      // Part of a day and the kind of hours stay as they were.
      const same = `${lastContext.hoursPerDay ? ` ${lastContext.hoursPerDay} hours` : ''}${lastContext.hourSource === 'sick' ? ' sick' : ''}`
      if (isConfirmation)
        enrichedInput = `book ${lastContext.startDate} to ${lastContext.endDate}${same}`
      else if (isFollowUpQuestion)
        enrichedInput = `tell me more about ${lastContext.startDate} to ${lastContext.endDate}${same}`
    }

    setMessages((prev) => [...prev, userMsg])
    setInput('')
    setIsTyping(true)

    // Small delay so the assistant feels responsive (typing indicator) rather
    // than answers appearing instantly. Processing itself is synchronous/local.
    responseTimer.current = window.setTimeout(() => {
      responseTimer.current = null
      const response = processChat(enrichedInput, state)
      if (response.action?.startDate) {
        setLastContext(response.action)
      }
      setMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          text: response.text,
          action: response.action,
        },
      ])
      setIsTyping(false)
    }, 420)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send(input)
    }
  }

  const handleAddToPlan = (msg: Message) => {
    if (
      !msg.action ||
      msg.action.type !== 'plan_vacation' ||
      msg.actionTaken ||
      addedMessages.current.has(msg.id)
    )
      return
    const vacation = {
      id: crypto.randomUUID(),
      startDate: msg.action.startDate,
      endDate: msg.action.endDate,
      hourSource: msg.action.hourSource ?? 'any',
      note: msg.action.note,
      locked: false,
      ...(msg.action.hoursPerDay !== undefined ? { hoursPerDay: msg.action.hoursPerDay } : {}),
    }
    // Time off locked since the reply was given would refuse the add; say so
    // here instead of marking the message added.
    if (planAddition(state, vacation).kind === 'locked') {
      setMessages((prev) => [
        ...prev,
        {
          id: 'locked-' + Date.now(),
          role: 'assistant',
          text: 'Not added: those dates overlap time off you locked. Unlock it first, then add again.',
        },
      ])
      return
    }
    addedMessages.current.add(msg.id)
    addVacation(vacation)
    setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, actionTaken: true } : m)))
  }

  const clearChat = () => {
    if (responseTimer.current !== null) window.clearTimeout(responseTimer.current)
    responseTimer.current = null
    setIsTyping(false)
    addedMessages.current.clear()
    setMessages([
      {
        id: 'welcome-' + Date.now(),
        role: 'assistant',
        text: 'Fresh start! What would you like to plan?',
      },
    ])
    setLastContext({})
  }

  const renderText = (text: string) => {
    const parts = text.replace(/(\w)'(?=\w)/g, '$1’').split(/(\*\*[^*]+\*\*)/g)
    return parts.map((part, i) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return (
          <strong key={i} className="font-semibold text-gray-900 dark:text-gray-100">
            {part.slice(2, -2)}
          </strong>
        )
      }
      return part.split('\n').map((line, j) => (
        <span key={`${i}-${j}`}>
          {j > 0 && <br />}
          {line}
        </span>
      ))
    })
  }

  const panelSize = expanded
    ? 'sm:w-[min(35rem,calc(100vw-2rem))] sm:h-[min(44rem,calc(100dvh-3rem))]'
    : 'sm:w-[25rem] sm:h-[min(34rem,calc(100dvh-3rem))]'

  // Suggestion chips adapt to context: after a date is discussed, lead with a
  // "tell me more" follow-up; otherwise show starters so the box is never blank.
  // Once you talk, two are enough: the words get the room.
  const chips = lastContext.startDate
    ? ['Tell me more about it', STARTERS[1]]
    : messages.length > 1
      ? STARTERS.slice(1, 3)
      : STARTERS

  const quiet =
    'w-11 h-11 flex items-center justify-center rounded-lg text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'

  return (
    <>
      {phone && (
        <div
          className="fixed inset-0 z-40 bg-black/50 animate-dim touch-none"
          onClick={close}
          aria-hidden
        />
      )}
      <div
        ref={panelRef}
        role="dialog"
        aria-label="Plan with chat"
        className={`fixed z-40 flex flex-col overflow-hidden shadow-2xl bg-white dark:bg-gray-900 border border-gray-200/80 dark:border-gray-700/60 max-sm:inset-x-0 max-sm:bottom-0 max-sm:h-[85dvh] max-sm:border-x-0 max-sm:border-b-0 max-sm:rounded-t-2xl max-sm:animate-sheet-in sm:bottom-5 sm:right-5 sm:rounded-2xl sm:animate-slide-up ${panelSize}`}
      >
        {/* Header */}
        <div className="flex items-center justify-between pl-5 pr-2 min-h-12 sm:min-h-14 border-b border-gray-200/80 dark:border-gray-700/60 shrink-0">
          <h2 className="text-base sm:text-lg font-semibold">Plan with chat</h2>
          <div className="flex items-center">
            {messages.length > 1 && (
              <button
                onClick={clearChat}
                className={quiet}
                title="New conversation"
                aria-label="Clear chat"
              >
                <RotateCcw className="w-5 h-5" aria-hidden />
              </button>
            )}
            {phone ? (
              <button
                onClick={close}
                className="h-12 px-3 text-sm font-semibold text-blue-600 dark:text-blue-400"
              >
                Done
              </button>
            ) : (
              <>
                <button
                  onClick={() => setExpanded(!expanded)}
                  className={quiet}
                  title={expanded ? 'Shrink' : 'Expand'}
                  aria-label={expanded ? 'Shrink chat' : 'Expand chat'}
                >
                  {expanded ? (
                    <Minimize2 className="w-5 h-5" aria-hidden />
                  ) : (
                    <Maximize2 className="w-5 h-5" aria-hidden />
                  )}
                </button>
                <button onClick={close} className={quiet} title="Close" aria-label="Close chat">
                  <X className="w-5 h-5" aria-hidden />
                </button>
              </>
            )}
          </div>
        </div>

        {/* Messages */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
          {messages.map((msg) => (
            <div
              key={msg.id}
              data-asked={msg.role === 'user' ? '' : undefined}
              className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'} animate-fade-in`}
            >
              <div
                className={`max-w-[85%] rounded-xl px-3.5 py-2.5 text-base leading-relaxed ${msg.role === 'user' ? 'bg-blue-600 hover:bg-blue-500 text-white' : 'bg-gray-100 dark:bg-gray-800 text-gray-900 dark:text-gray-100'}`}
              >
                <div>{renderText(msg.text)}</div>
                {msg.action && msg.action.type === 'plan_vacation' && (
                  <div className="mt-2">
                    {msg.actionTaken ? (
                      <span className="text-[13px] text-emerald-600 dark:text-emerald-400 font-medium">
                        ✓ Added to calendar
                      </span>
                    ) : (
                      <button
                        onClick={() => handleAddToPlan(msg)}
                        className={`flex items-center gap-2 px-4 min-h-11 text-sm font-semibold rounded-xl transition-colors ${msg.action.short ? 'bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-600' : 'bg-blue-600 hover:bg-blue-500 text-white'}`}
                        title="Add this time off to your calendar"
                      >
                        <CalendarPlus size={18} />
                        {msg.action.short ? 'Add it anyway' : 'Add to calendar'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
          {isTyping && (
            <div className="flex justify-start animate-fade-in">
              <div className="bg-gray-100 dark:bg-gray-800/60 rounded-xl px-3.5 py-3 flex items-center gap-1">
                <span
                  className="w-1.5 h-1.5 rounded-full bg-gray-400 animate-bounce"
                  style={{ animationDelay: '0ms' }}
                />
                <span
                  className="w-1.5 h-1.5 rounded-full bg-gray-400 animate-bounce"
                  style={{ animationDelay: '120ms' }}
                />
                <span
                  className="w-1.5 h-1.5 rounded-full bg-gray-400 animate-bounce"
                  style={{ animationDelay: '240ms' }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Suggestion chips — wrap so every chip is reachable (a hidden-
              scrollbar horizontal row left overflowed chips unreachable on
              desktop, where there's no touch-scroll). */}
        <div className="px-5 pb-3 pt-2 shrink-0">
          <div className="flex flex-wrap gap-2">
            {chips.map((c) => (
              <button
                key={c}
                onClick={() => send(c)}
                disabled={isTyping}
                className="whitespace-nowrap min-h-9 px-3 text-sm rounded-xl border border-gray-200 dark:border-gray-700/60 text-blue-600 dark:text-blue-400 hover:border-gray-400 dark:hover:border-gray-500 transition-colors disabled:opacity-50"
              >
                {c.replaceAll("'", '’')}
              </button>
            ))}
          </div>
        </div>

        {/* Input */}
        <div className="px-5 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] border-t border-gray-200 dark:border-gray-700/60 shrink-0">
          <div className="flex gap-2">
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Take off July 14 to 18"
              className="flex-1 min-w-0 min-h-11 px-3.5 text-base bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
            <button
              onClick={() => send(input)}
              disabled={!input.trim() || isTyping}
              className="w-11 h-11 flex items-center justify-center bg-blue-600 hover:bg-blue-500 disabled:bg-gray-300 dark:disabled:bg-gray-700 disabled:cursor-not-allowed text-white rounded-xl transition-colors shrink-0"
              title="Send"
              aria-label="Send message"
            >
              <Send className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </>
  )
}
