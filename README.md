# Schedule Planner

A browser-based PTO and vacation accrual planner. Track vacation, sick, and bank hours, project balances forward, and plan time off with an interactive calendar. Your plan stays in your browser unless you link a device.

**Live:** [planner.koenvandenbrand.com](https://planner.koenvandenbrand.com/)

## Why this exists

Many employers use timecard systems that track vacation accrual balances but offer no forward-looking planning view. You can see "you have 47.3 hours today" but cannot easily answer:

- "If I take the week of September 15 off, will I have enough hours by then?"
- "What will my balance be on December 31?"
- "Am I going to lose hours to the carryover cap?"

Schedule Planner solves this by projecting your balances forward day-by-day — accounting for accruals, planned time off, bank hours payouts, sick leave grants, and carryover caps — so you can plan with confidence.

## Features

- **Forward projection** — see your projected balance on any future date across all pools (vacation, sick, bank)
- **Balance Forecast chart** — compact visual of your total balance from today through year-end with carryover-cap overlay; hover any week to read the projected balance
- **Interactive calendar** — click days to plan time off, each day shows projected total balance
- **15-minute partial days** — schedule appointments down to quarter-hour precision (e.g. 10:00–11:45)
- **Timezone-aware "today"** — scheduled time off for today reduces available hours immediately, using your profile timezone; future time off is included in forecasts
- **Reconcile past entries** — click any past planned day to record the *actual* hours used (e.g. scheduled 8h but only took 5h), with the difference auto-credited back to the right pool
- **Log unscheduled past absences** — click any past day to retroactively log a sick day; deducts from the matching pool and stays in sync with your timecard system
- **Month picker** — click the month title to jump to any month/year instantly
- **What-if planner** — check trip affordability before committing, with a clear yes/no panel and earliest-affordable date suggestion
- **Upcoming events dropdown** — top-bar pill showing the next planned time off plus a click-to-expand list of all future entries, holidays, and paydays
- **Accrual tier tracking** — handles tier transitions based on years of service
- **Carryover cap warnings** — alerts when vacation might exceed cap at year-end, plus an at-risk band on the forecast chart
- **Holiday awareness** — 12 US federal holidays computed by formula, correct for any year; weekend holidays that would land on another holiday (e.g. Christmas Eve/Day in 2027–2028) move to the next free weekday instead of being lost
- **Bank hours** — track extra hours worked, with history view and undo on delete
- **Sick leave** — annual grant with carryover cap and max-balance cap, projected across years
- **Bank hours payout** — by default all banked hours are paid out at the end of Dec 31; optionally a second payout date, or payouts on the first payday on/after each date
- **Chat assistant** — plan time off with natural language
- **Fully customizable** — accrual tiers, rates, holidays, pay periods, work schedule, timezone
- **Responsive layout** — reflows cleanly from mobile (360 px) up to ultra-wide
- **Dark mode** — refined dark-first aesthetic with blue/teal GIS-inspired theme
- **Import/Export** — backup and restore your data as JSON, including straight from the welcome screen after browser data is cleared
- **Guided tour** — spotlight walkthrough of all features
- **Auto-update** — gentle banner when a new version is deployed, no data loss
- **Privacy-first** — all data stays in your browser (localStorage + IndexedDB, with JSON export for real backups), and nothing is sent anywhere until you link a device yourself; then an unreadable copy travels between your own devices ([how](docs/linking.md))

## Tech stack

- Vite + React 19 + TypeScript (strict mode)
- Tailwind CSS v4
- date-fns for date math
- lucide-react for icons
- Vitest + React Testing Library for tests

## How the projection works

The projection engine (`src/lib/projection.ts`) is a pure function that processes events chronologically:

1. **Start** from current balances (vacation, sick, bank) as of today
2. **Generate events** — paydays (accruals), planned vacation deductions, carryover adjustments, bank hour payouts, annual sick leave grants
3. **Sort chronologically** with deterministic ordering for same-day events
4. **Process each event** updating the appropriate balance pool
5. **Return** final balances, event trail, and totals

Key behaviors:
- **Tier transitions** are prorated across the pay period that contains your service anniversary
- **Bank hours payout** zeros the bank balance on each configured payout date (default: end of Dec 31, after that day's banked and used hours)
- **Sick leave grant** applies the carryover cap on Jan 1, then adds the annual grant, then enforces the max-balance cap
- **Vacation carryover** caps vacation hours on the payout date; the excess is paid out on the configured payout date
- **"Any" pool deduction** uses bank first, then vacation, then sick
- **Partial days** deduct the configured hours per day in 15-minute increments

## Understanding your balances

**Available now** includes scheduled PTO through today, immediately. Expand **Balance details** for the recorded balance, applied hours and resulting available hours per pool. **Looking ahead** shows future plans and accruals separately. Reopening the app records elapsed days once; it does not deduct them again.

See [the balance model and release checklist](docs/balance-model.md) for the accounting rules and verification coverage.

## Calendar export

Settings → Data → Calendar export downloads a one-time `.ics` snapshot. Single-day
partial absences with saved clock times export at those times in your profile's
timezone. Full days, multi-day entries and partial entries without a valid saved
clock interval remain all-day events; untimed partial entries say so in their
description. Time-off events retain the existing Out-of-Office hint, while
informational events remain free. Actual availability/presence depends on the
calendar app and destination account, including Outlook/Teams.

Repeated file imports can create duplicates. Editing or deleting an entry here
does not update or remove an earlier imported copy. For refreshes, use a separate
calendar containing **only** Schedule Planner imports, remove its previous imported
events, then import the new snapshot. Never clear a calendar containing personal
or work appointments. If you already imported into your main calendar, review and
remove only the specific old planner copies yourself before importing again.

Stable event IDs are retained for compatibility, but are not a synchronization
guarantee. The app does not publish a subscription URL or send cancellation
messages. [Microsoft explains the difference between importing a snapshot and
subscribing to a calendar](https://support.microsoft.com/en-us/office/import-or-subscribe-to-a-calendar-in-outlook-com-or-outlook-on-the-web-cff1429c-5af6-41ec-a5b4-74f2c278e98c).

## Data persistence

Your plan lives in your browser. The app writes every change to two stores in parallel:

- **localStorage** — read first on load (synchronous, fastest path).
- **IndexedDB** — written alongside localStorage; read as a fallback if localStorage is empty.

Both are durable across normal page reloads and browser restarts. **Neither survives** any of the following:

- Clearing site data, cookies, or "browsing data" for this site in browser settings.
- Private / Incognito windows (data is wiped when the window closes).
- The browser evicting storage under disk-pressure (rare, but possible — neither localStorage nor IndexedDB is granted persistent storage by default).
- Switching browsers, profiles, or devices.

For real backups, use **Settings → Data → Export** to download a JSON snapshot you can keep elsewhere or restore later. Import the same JSON to restore.

## Customizing for your employer

Open **Settings > Policy** to customize:

- **Accrual tiers** — add/remove tiers, set hours per pay period for each tenure range
- **Pay period** — set the length in days (14 for bi-weekly, 7 for weekly, etc.)
- **Carryover** — choose annual accrual cap, fixed hours cap, or unlimited
- **Work schedule** — select which days of the week are work days
- **Holidays** — add/remove holidays with fixed-date, nth-weekday, or last-weekday rules
- **Hours per day** — default is 8, adjust for your schedule
- **Sick leave** — annual grant, carryover cap, and max balance
- **Bank hours payout** — first and second payout dates (set both the same for one yearly payout) and whether payout happens on the date itself or the first payday on/after it

## Privacy

All data is stored locally in your browser's IndexedDB and localStorage. Nothing is sent to any server until you link a second device yourself. Linked devices exchange a copy that only they can read; what the small server behind it can and can't see is in [docs/linking.md](docs/linking.md). There is no analytics, tracking, or telemetry of any kind. No account is needed.

To move your data between browsers, link them in Settings → Devices, or use a backup file in Settings → Data.

## Feedback & Issues

Found a bug, incorrect calculation, or have a feature idea? [Open an issue](https://github.com/interestingcodelol/schedule-planner/issues/new/choose) — templates are provided for bug reports, feature requests, and calculation issues.

This project is maintained by a single developer. Pull requests are not accepted at this time, but feedback via issues is welcome.

## Hosting, deploying and rolling back

Notes for maintainers. The planner itself is static files at both addresses. The one piece of server code is the small server that links devices (`linking-worker/`): it is deployed apart from the planner, answers only `/link/*` on the permanent address, and the planner works without it ([docs/linking.md](docs/linking.md)).

| Address | Served by | Deployed by |
| --- | --- | --- |
| `https://planner.koenvandenbrand.com/` (permanent) | Cloudflare Workers static assets (`wrangler.jsonc`) | `npm run deploy`, or the optional workflow below |
| `https://interestingcodelol.github.io/schedule-planner/` (previous) | GitHub Pages, the "bridge" build that moves saved planners | `.github/workflows/pages.yml` on every push to `main` |

How saved planners move from the previous address is in [docs/address-migration.md](docs/address-migration.md). Never set a custom domain on the repository's Pages: it would redirect the previous address away and strand every planner still saved there.

### Deploying the permanent address

Once per machine: `npx wrangler login` (an account with access to the Worker). Then, from the repository:

```sh
git checkout main && git pull
npm run deploy
```

`npm run deploy` (`scripts/deploy.mjs`) refuses to run unless the checkout is clean and exactly `origin/main`. It then runs `npm ci`, builds, checks that `dist/version.json` names that commit, deploys with the wrangler version pinned in `package-lock.json`, and runs the live check below. `npm run deploy -- --dry-run` builds and validates without deploying.

Optional: `.github/workflows/deploy-permanent.yml` does the same from GitHub Actions. It only runs when started by hand on `main`, never from pull requests. To turn it on: first create a repository environment named `permanent-address`, limit its deployment branches to `main` and add yourself as a required reviewer (without the branch rule, anyone with write access could run an edited copy of the workflow from another branch). Then create a Cloudflare API token with only **Account › Workers Scripts › Edit** for this account and **Zone › Workers Routes › Edit** for the domain's zone (wrangler.jsonc declares the custom domain, so every deploy re-states it). Add it, together with the account ID, as the environment secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, then set the repository variable `PERMANENT_DEPLOY` to `on`.

### Checking what is live

```sh
npm run verify:live              # permanent address serves HEAD, with the expected headers
npm run verify:live -- --bridge  # also: the previous address serves the bridge from the same commit
```

The check is read-only. It confirms that `version.json` names the expected commit, that every page answers with exactly the response headers in `public/_headers`, that hashed assets are cached as immutable, and that `http://` redirects to `https://`. After each push to `main`, the `verify-bridge` job in `pages.yml` checks the previous address in the same way.

### Rolling back

- **Permanent address:** run `npx wrangler deployments list`, then `npx wrangler rollback <version-id>`, then `npm run verify:live -- --commit <that version's commit>`. Rolling back changes only the files served. Planners are saved in each visitor's browser, so a rollback never touches them.
- **Previous address:** unset the repository variable `PLANNER_BRIDGE` and re-run the Pages workflow. The full app returns there with every planner it held. See "Rollout sequence" in [docs/address-migration.md](docs/address-migration.md) for what that does and does not undo.

### Response headers

`public/_headers` sets the permanent address's headers: a strict Content-Security-Policy, HSTS, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, Cross-Origin-Opener-Policy and caching. The file explains each choice. `vite preview` and the address-move test servers apply the same file, so the browser tests run under the production headers. If you change the move page's inline styles (`MOVE_PAGE_CSS` in `src/migration/ui.ts`), update the hash in `public/_headers`. `npm test` fails until the two match. The bridge build computes its own `<meta>` policy from the same text.

## License

MIT — see [LICENSE](LICENSE)
