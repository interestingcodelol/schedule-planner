import { AlertTriangle, CheckCircle } from 'lucide-react'
import { keepDates, type Answer, type Fix } from '../lib/answer'

/** Can I take this off? One word, one sentence, and every later trip by name. */
export function AnswerBox({
  answer,
  note,
  onFix,
}: {
  answer: Answer
  note?: string
  onFix?: (fix: Fix) => void
}) {
  const { yes, word, sentence, facts, plans, morePlans, fixes } = answer
  const trouble = plans.filter((p) => !p.covered)
  return (
    <div
      role="status"
      className={`rounded-xl border-l-4 px-4 py-3 text-sm ${
        yes
          ? 'bg-emerald-50 dark:bg-emerald-900/15 border-emerald-500'
          : 'bg-amber-50 dark:bg-amber-900/15 border-amber-500'
      }`}
    >
      <p
        className={`flex items-center gap-2 text-base font-bold ${
          yes ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'
        }`}
      >
        {yes ? (
          <CheckCircle className="w-5 h-5 shrink-0" aria-hidden />
        ) : (
          <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden />
        )}
        {word}
      </p>
      <p className="mt-1 leading-snug text-gray-700 dark:text-gray-200">{keepDates(sentence)}</p>
      {note && (
        <p className="mt-1 leading-snug text-gray-700 dark:text-gray-200">{keepDates(note)}</p>
      )}
      {facts && (
        <p className="mt-1 leading-snug text-gray-500 dark:text-gray-400">{keepDates(facts)}</p>
      )}
      {/* When all is well the sentence says so; a list only when a trip is not. */}
      {trouble.length > 0 && plans.length > 1 && (
        <ul className="mt-2 pt-2 border-t border-gray-900/10 dark:border-white/10 space-y-1">
          {plans.map((p) => (
            <li key={p.id} className="flex justify-between gap-3">
              <span className="min-w-0 truncate">{p.name}</span>
              <span
                className={`shrink-0 ${
                  p.covered
                    ? 'text-gray-500 dark:text-gray-400'
                    : 'font-medium text-amber-700 dark:text-amber-300'
                }`}
              >
                {p.text}
              </span>
            </li>
          ))}
          {morePlans > 0 && (
            <li className="text-gray-500 dark:text-gray-400">{morePlans} more covered</li>
          )}
        </ul>
      )}
      {onFix && fixes.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {fixes.map((f) => (
            <button
              key={f.type}
              onClick={() => onFix(f)}
              className="flex-1 min-h-11 sm:min-h-9 px-3 py-1.5 font-semibold leading-snug rounded-lg bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
            >
              {f.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
