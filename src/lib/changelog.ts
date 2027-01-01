export type ChangelogEntry = {
  /** Sortable id, newest first in the array (e.g. '2026-06-08'). */
  id: string
  /** The month people read above it. */
  month: string
  /** What someone can now do, and one sentence on it. */
  changes: [title: string, text: string][]
}

/**
 * What's new, for people. Add an entry at the TOP for each release; a dot
 * shows until someone opens it. Three or four changes that someone would
 * notice, in their words. Repairs share one line.
 */
export const changelog: ChangelogEntry[] = [
  {
    id: '2026-12-31',
    month: 'December 2026',
    changes: [
      // Only where devices can be linked (docs/linking.md).
      ...(import.meta.env.VITE_LINKING === 'off' ? [] : [
        ['On your phone and your computer', 'Link them once in Settings and both show the same plan. No account.'] as [string, string],
      ]),
      ['A plain yes or not quite', 'Pick a day and see if you can take it, what it costs, and what would work instead.'],
      ['At home on your phone', 'Swipe to another month, swipe a panel away, and get everywhere from the bar at the bottom.'],
      ['Harder to lose', 'One tap undoes a mistake, and the planner opens without a signal.'],
    ],
  },
  {
    id: '2026-11-24-bank',
    month: 'November 2026',
    changes: [
      ['Bank hours end with the year', 'They’re paid out on December 31, or on dates you choose in Settings.'],
      ['Restore from the first screen', 'Pick your backup file, with nothing to set up first.'],
      ['A look into January', 'From November on, you see what carries over and where your sick hours start.'],
      ['Holidays on a weekend', 'Christmas Eve and Christmas Day both keep their day off, and so does the day after Thanksgiving.'],
    ],
  },
  {
    id: '2026-09-30-calendar',
    month: 'September 2026',
    changes: [
      ['Today counts right away', 'Time off you take today shows in every number at once.'],
      ['See how it adds up', 'Press Available now to see where every hour went.'],
      ['Better calendar files', 'Part days export with their times, in your time zone.'],
    ],
  },
  {
    id: '2026-06-08-2',
    month: 'June 2026',
    changes: [
      ['A forecast for sick hours', 'It warns you before unused hours end.'],
      ['Add bank hours from the top', 'No separate panel.'],
      ['Holidays count as time off', 'Your next day off can be a paid holiday.'],
      ['Your limit grows with you', 'It rises by itself when your years of service do.'],
    ],
  },
  {
    id: '2026-05-26',
    month: 'May 2026',
    changes: [
      ['A backup you can mail yourself', 'Restore it on any device.'],
      ['More exact hours', 'Across pay periods, holidays and time zones.'],
    ],
  },
]

export const LATEST_CHANGELOG_ID = changelog[0]?.id ?? ''

const SEEN_KEY = 'schedule-planner-changelog-seen'

/** True when there's a release the user hasn't opened the panel for yet. */
export function hasUnseenChangelog(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) !== LATEST_CHANGELOG_ID
  } catch {
    return false
  }
}

/** Record that the user has seen the latest release notes. */
export function markChangelogSeen(): void {
  try {
    localStorage.setItem(SEEN_KEY, LATEST_CHANGELOG_ID)
  } catch {
    // Non-fatal — the dot will just show again next time.
  }
}
