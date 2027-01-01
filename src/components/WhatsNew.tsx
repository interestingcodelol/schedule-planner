import { changelog } from '../lib/changelog'
import { Sheet } from './Sheet'

export function WhatsNew({ onClose }: { onClose: () => void }) {
  return (
    <Sheet title="What’s new" onClose={onClose}>
      <div className="space-y-8 pb-2">
        {changelog.map((entry) => (
          <section key={entry.id}>
            <h3 className="text-sm font-medium text-gray-500 dark:text-gray-400">{entry.month}</h3>
            <dl className="mt-2.5 space-y-3.5 text-base leading-snug">
              {entry.changes.map(([title, text]) => (
                <div key={title}>
                  <dt className="font-semibold">{title}</dt>
                  <dd className="mt-0.5 text-base leading-snug text-gray-500 dark:text-gray-400 text-pretty">
                    {text}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Sheet>
  )
}
