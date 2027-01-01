import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  addDays,
  addMonths,
  differenceInCalendarDays,
  endOfMonth,
  endOfYear,
  format,
  isSameMonth,
  parseISO,
  startOfDay,
  startOfMonth,
} from 'date-fns'
import { useAppState } from '../context'
import { getNowInZone } from '../lib/timeUtils'
import { bookedTitle, hrs, keepDates, plural } from '../lib/answer'
import { isLow } from '../lib/dayInfo'
import { forecastSamples, type ForecastMode } from '../lib/forecastSamples'
import { between } from '../lib/glide'
import type { PlannedVacation } from '../lib/types'
import { useGlide } from '../lib/useGlide'
import { carryoverCapForDate, getCarryoverOutlook, getSickOutlook } from '../lib/projection'

const PAD = { l: 6, r: 6, t: 10, b: 24 }
const ACCENT = { vacation: 'rgb(59, 130, 246)', sick: 'rgb(244, 63, 94)' }
/** A day the line does something worth a word. */
type Mark = { day: number; value: number; tail: string; stop: boolean }
/** What a trip is called in "10.02 after ...", with or without a name. */
const after = (v: PlannedVacation) =>
  v.note?.trim() ? `after ${v.note.trim()}` : `after your ${bookedTitle(v).toLowerCase()}`
const LOW = 'text-amber-600 dark:text-amber-400'
const INK = 'text-gray-900 dark:text-gray-100'
/** Smooth, equal, and gone when less motion is asked for. */
const SOFT = 'transition-opacity duration-150 motion-reduce:transition-none'

/** Your hours from today to after your last trip: what each trip leaves, and
 *  the one day the yearly limit takes something. */
export function HoursChart() {
  const { state } = useAppState()
  const todayIso = getNowInZone(state.profile.timezone || 'America/New_York').isoDate
  const [mode, setMode] = useState<ForecastMode>('vacation')
  const today = useMemo(() => startOfDay(parseISO(todayIso)), [todayIso])
  const limit = useMemo(() => getCarryoverOutlook(state), [state])
  const sick = useMemo(() => getSickOutlook(state), [state])
  const trips = useMemo(
    () =>
      state.plannedVacations
        .filter(
          (v) =>
            v.kind !== 'logged_past' &&
            v.endDate >= todayIso &&
            (mode === 'sick'
              ? v.hourSource === 'sick'
              : v.hourSource !== 'sick' && v.hourSource !== 'bank'),
        )
        .sort((a, b) => a.endDate.localeCompare(b.endDate)),
    [state.plannedVacations, todayIso, mode],
  )
  const end = useMemo(() => {
    const far = [endOfYear(today), endOfMonth(addMonths(today, 2))]
    if (limit.payoutDate) far.push(endOfMonth(limit.payoutDate))
    if (trips.length) far.push(endOfMonth(parseISO(trips[trips.length - 1].endDate)))
    const last = startOfDay(new Date(Math.max(...far.map(Number))))
    const most = startOfDay(addMonths(today, 14))
    return last < most ? last : most
  }, [today, limit.payoutDate, trips])
  const samples = useMemo(() => forecastSamples(state, mode, today, end), [state, mode, today, end])

  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 350, h: 180 })
  useLayoutEffect(() => {
    const el = box.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () =>
      el.clientWidth &&
      el.clientHeight &&
      setSize((s) =>
        s.w === el.clientWidth && s.h === el.clientHeight
          ? s
          : { w: el.clientWidth, h: el.clientHeight },
      )
    measure()
    const seen = new ResizeObserver(measure)
    seen.observe(el)
    return () => seen.disconnect()
  }, [])
  const { w, h } = size
  const span = Math.max(1, differenceInCalendarDays(end, today))
  /** The limits, as today: a dashed line each, stepping up on the day one rises. */
  const caps = useMemo(() => {
    const at = (cap: (d: Date) => number | null | undefined) =>
      samples.map((s) => cap(s.date) ?? null)
    const all =
      mode === 'vacation'
        ? [at((d) => carryoverCapForDate(state, d))]
        : [at(() => state.policy.sickLeaveMaxBalance), at(() => state.policy.sickLeaveCarryoverCap)]
    return all.filter((c) => c.some((v) => v !== null))
  }, [samples, mode, state])
  const top = Math.max(...samples.map((s) => s.value), ...caps.flat().map((v) => v ?? 0), 1)
  const x = (day: number) => PAD.l + (day / span) * (w - PAD.l - PAD.r)
  const y = (v: number) => h - PAD.b - (Math.max(0, v) / top) * (h - PAD.t - PAD.b)
  const line = samples
    .map(
      (s, i) =>
        `${i ? 'L' : 'M'}${x(differenceInCalendarDays(s.date, today)).toFixed(1)} ${y(s.value).toFixed(1)}`,
    )
    .join('')

  const dashes = caps.map((cap) => {
    let d = ''
    let before: number | null = null
    cap.forEach((v, i) => {
      if (v === null) return void (before = null)
      const px = x(differenceInCalendarDays(samples[i].date, today)).toFixed(1)
      d +=
        before === null
          ? `M${px} ${y(v).toFixed(1)}`
          : `L${px} ${y(before).toFixed(1)}L${px} ${y(v).toFixed(1)}`
      before = v
    })
    return d
  })

  /** The hours on every day. Between two samples nothing changes, so this is exact. */
  const days = useMemo(() => {
    const out: number[] = []
    for (const s of samples) {
      const n = differenceInCalendarDays(s.date, today)
      while (out.length < n) out.push(out[out.length - 1] ?? s.value)
      out[n] = s.value
    }
    return out
  }, [samples, today])
  const marks = useMemo(() => {
    const out: Mark[] = trips
      .filter((t) => parseISO(t.endDate) <= end)
      .map((t) => {
        const day = differenceInCalendarDays(parseISO(t.endDate), today)
        return { day, value: days[day], tail: after(t), stop: true }
      })
    if (
      mode === 'vacation' &&
      limit.payoutDate &&
      limit.projectedPayout >= 0.25 &&
      limit.payoutDate <= end
    )
      out.push({
        day: differenceInCalendarDays(limit.payoutDate, today),
        value: 0,
        tail: `hours, ${hrs(limit.projectedPayout)} paid out`,
        stop: false,
      })
    return out
  }, [days, trips, end, today, mode, limit])
  const stops = marks.filter((m) => m.stop)
  const least = days.reduce((a, v, i) => (v < days[a] - 0.004 ? i : a), 0)
  const perWork = state.policy.hoursPerWorkDay
  const name = (day: number) => format(addDays(today, day), day > 330 ? 'MMM d, yyyy' : 'MMM d')
  const says = (day: number) => {
    const m = marks.find((k) => k.day === day)
    return {
      day: name(day),
      value: hrs(days[day]),
      tail: m?.tail ?? (hrs(days[day]) === '1' ? 'hour' : 'hours'),
    }
  }
  const amount = (v: number) => (
    <span className={`font-semibold ${isLow(v, perWork) ? LOW : INK}`}>{hrs(v)}</span>
  )

  const card = useRef<HTMLElement>(null),
    dot = useRef<HTMLSpanElement>(null),
    rule = useRef<HTMLSpanElement>(null)
  const words = useRef<HTMLParagraphElement>(null),
    slider = useRef<HTMLDivElement>(null)
  const drawn = useRef(-1)
  const glide = useGlide({
    left: PAD.l,
    right: w - PAD.r,
    count: days.length,
    stops: stops.map((m) => x(m.day)),
    draw: (at) => {
      const t = ((at - PAD.l) / (w - PAD.l - PAD.r)) * span
      dot.current!.style.transform = `translate3d(${at.toFixed(2)}px,${y(between(days, t)).toFixed(2)}px,0)`
      rule.current!.style.transform = `translate3d(${at.toFixed(2)}px,0,0)`
      const day = Math.min(days.length - 1, Math.round(t))
      if (day === drawn.current) return
      drawn.current = day
      const s = says(day),
        [a, b, c] = words.current!.children
      a.textContent = s.day
      b.textContent = s.value
      c.textContent = s.tail
      const low = isLow(days[day], perWork)
      b.className = `shrink-0 font-semibold ${low ? LOW : INK}`
      slider.current!.setAttribute('aria-valuenow', String(day))
      slider.current!.setAttribute('aria-valuetext', `${s.day}, ${s.value} ${s.tail}`)
    },
    show: (on) => {
      card.current?.toggleAttribute('data-glide', on)
    },
  })
  // Another line or another size: what was shown belongs to the old one.
  useLayoutEffect(
    () => () => {
      drawn.current = -1
      glide.end()
    },
    [glide, days, w, h],
  )

  const months = useMemo(() => {
    const out: Date[] = []
    for (let m = startOfMonth(addMonths(today, 1)); m <= end; m = addMonths(m, 1)) out.push(m)
    const every = Math.ceil(out.length / Math.max(1, Math.floor(w / 58)))
    return out.filter((_, i) => i % every === 0)
  }, [today, end, w])

  const cap = limit.payoutDate ? limit.cap : carryoverCapForDate(state, today)
  const note =
    mode === 'vacation'
      ? limit.isOver && limit.payoutDate
        ? {
            text: `${hrs(limit.projectedPayout)} hours over the limit of ${hrs(limit.cap ?? 0)} are paid out on ${format(limit.payoutDate, 'MMMM d')}, unless you use them first.`,
            short: true,
          }
        : cap !== null
          ? {
              text: `The dashed line is your limit, ${hrs(cap)} hours${limit.payoutDate ? ` on ${format(limit.payoutDate, 'MMMM d')}` : ''}. You\u00a0stay\u00a0under\u00a0it.`,
              short: false,
            }
          : null
      : sick.projectedForfeit > 0
        ? {
            text: `${plural(sick.projectedForfeit, 'sick hour')} over the limit of ${hrs(sick.carryoverCap ?? 0)} end on ${format(sick.forfeitDate, 'MMMM d')}. They aren’t paid out.`,
            short: true,
          }
        : {
            text: `${sick.carryoverCap !== undefined ? `Up to ${hrs(sick.carryoverCap)} move to the next year, and you` : 'You'} can have ${hrs(sick.maxBalance)} at most. Sick hours aren’t paid out.`,
            short: false,
          }

  const accent = ACCENT[mode]
  const kind = mode === 'vacation' ? 'Vacation' : 'Sick'
  const all = [
    `${hrs(days[0])} today`,
    ...[...marks]
      .sort((a, b) => a.day - b.day)
      .map((m) => {
        const s = says(m.day)
        return `${s.day}, ${s.value} ${s.tail}`
      }),
    `${hrs(days[days.length - 1])} on ${name(days.length - 1)}`,
  ]

  return (
    <section
      ref={card}
      className="group/line glass-card rounded-2xl px-4 pt-2 sm:pt-3 pb-3 flex flex-col lg:h-full"
      aria-label="Your hours ahead"
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-base font-semibold whitespace-nowrap">Hours ahead</h3>
        <div
          className="flex p-0.5 rounded-lg bg-gray-100 dark:bg-gray-800 text-[13px] font-medium"
          role="tablist"
          aria-label="Which hours"
        >
          {(['vacation', 'sick'] as const).map((m) => (
            <button
              key={m}
              role="tab"
              aria-selected={mode === m}
              onClick={() => setMode(m)}
              className={`h-9 sm:h-7 px-3 rounded-md transition-colors ${mode === m ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100' : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'}`}
            >
              {m === 'vacation' ? 'Vacation' : 'Sick'}
            </button>
          ))}
        </div>
      </div>
      {/* One line does the talking: the day under the finger, or today and the least you'll have. */}
      <div className="relative h-6 mt-1 mb-1.5 text-sm leading-6 whitespace-nowrap tabular-nums">
        <p
          className={`text-gray-500 dark:text-gray-400 ${SOFT} delay-150 group-data-glide/line:delay-0 group-data-glide/line:duration-0 group-data-glide/line:opacity-0 motion-reduce:delay-0`}
        >
          {amount(days[0])} today,{' '}
          {least ? (
            <>
              lowest {amount(days[least])} on {name(least)}
            </>
          ) : (
            <>the lowest until {name(days.length - 1)}</>
          )}
        </p>
        <p
          ref={words}
          aria-hidden
          data-testid="day-line"
          className={`absolute inset-0 flex text-gray-500 dark:text-gray-400 opacity-0 ${SOFT} group-data-glide/line:opacity-100 group-data-glide/line:duration-0`}
        >
          <span className={`shrink-0 min-w-14 ${INK}`} />
          <span className="shrink-0 font-semibold" />
          <span className="ml-1 truncate" />
        </p>
      </div>
      <div
        ref={box}
        data-testid="hours-chart"
        className="relative h-40 lg:h-auto lg:flex-1 lg:min-h-28 lg:max-h-80"
      >
        <svg
          viewBox={`0 0 ${w} ${h}`}
          className="absolute inset-0 w-full h-full"
          role="img"
          aria-label={`${kind} hours until ${format(end, 'MMMM d, yyyy')}: ${all.join('; ')}`}
        >
          <defs>
            <linearGradient id="under-line" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={accent} stopOpacity="0.38" />
              <stop offset="1" stopColor={accent} stopOpacity="0.02" />
            </linearGradient>
          </defs>
          {dashes.map((d, i) => (
            <path
              key={i}
              d={d}
              fill="none"
              stroke="rgb(148, 163, 184)"
              strokeOpacity="0.6"
              strokeDasharray="3 4"
            />
          ))}
          <path
            d={`${line}L${x(span).toFixed(1)} ${h - PAD.b}L${x(0)} ${h - PAD.b}Z`}
            fill="url(#under-line)"
          />
          <path
            d={line}
            fill="none"
            stroke={accent}
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {[{ day: 0, value: days[0] }, ...stops].map((m, i) => (
            <circle
              key={i}
              cx={x(m.day)}
              cy={y(m.value)}
              r="3.5"
              fill={accent}
              stroke="white"
              strokeWidth="1.5"
            />
          ))}
          {months.map((m) => (
            <text
              key={m.getTime()}
              x={Math.min(x(differenceInCalendarDays(m, today)), w - 24)}
              y={h - 5}
              fontSize="12"
              className="fill-gray-500 dark:fill-gray-400"
            >
              {format(m, m.getMonth() === 0 && !isSameMonth(m, today) ? "MMM ''yy" : 'MMM')}
            </text>
          ))}
        </svg>
        <span
          ref={rule}
          aria-hidden
          className={`absolute left-0 top-0 bottom-6 -ml-px w-px bg-gray-400 dark:bg-gray-500 opacity-0 pointer-events-none will-change-transform ${SOFT} group-data-glide/line:opacity-100 group-data-glide/line:duration-0`}
        />
        <span
          ref={dot}
          aria-hidden
          style={{ background: accent }}
          className={`absolute -left-1.75 -top-1.75 w-3.5 h-3.5 rounded-full border-2 border-white opacity-0 pointer-events-none will-change-transform ${SOFT} group-data-glide/line:opacity-100 group-data-glide/line:duration-0`}
        />
        {/* Reaches past the drawing, so a finger can start beside it. */}
        <div
          ref={slider}
          role="slider"
          tabIndex={0}
          aria-label={`${kind} hours, day by day`}
          aria-valuemin={0}
          aria-valuemax={days.length - 1}
          aria-valuenow={0}
          aria-valuetext={`Today, ${hrs(days[0])} hours`}
          className="glide absolute inset-0 rounded-md"
          {...glide.on}
        />
      </div>
      {note && (
        <p
          className={`mt-2 text-[13px] leading-5 text-pretty ${note.short ? LOW : 'text-gray-500 dark:text-gray-400'}`}
        >
          {keepDates(note.text)}
        </p>
      )}
    </section>
  )
}
