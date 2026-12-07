# Moving the planner to its permanent address

Schedule Planner keeps every planner in the visitor's own browser (localStorage and
IndexedDB). Nothing is stored on a server. Browsers tie that storage to the exact
address (origin) a page is served from, so moving the app to a new address would,
done naively, leave everyone's planner behind at the old one.

This note describes how the planner moves to its **permanent address** with no data
loss, while old bookmarks and links keep working.

## Goals

1. **Nothing is lost.** No step deletes data at the previous address, and no step at
   the permanent address writes over a newer planner.
2. **Bookmarks keep working.** Every path, query string and fragment at the previous
   address leads to the same page at the permanent address.
3. **Visitors barely notice.** Visitors with no saved planner are sent on at once.
   Visitors with a planner see one short "moving your planner" card with one button.
4. **Nothing leaves the browser.** The planner goes straight from one tab to another.
   It never appears in a URL and is never sent to any server.

## What is stored, and where

| Store | Key | Contents |
| --- | --- | --- |
| localStorage | `schedule-planner-state-v2` | The live planner (JSON) |
| localStorage | `schedule-planner-v2-initialized` | Marker: v2 storage set up (or reset) |
| localStorage | `schedule-planner-state-v1`, `leave-lens-state-v1` | Originals from older versions, kept read-only |
| localStorage | `schedule-planner-state-v2-recovery-*` | Unreadable copies kept for recovery |
| localStorage | `schedule-planner-last-export`, `schedule-planner-changelog-seen` | Backup reminder and What's New state |
| IndexedDB `schedule-planner` v1, store `state` | `app-state-v2` | Second copy of the live planner |
| same store | `schema-v2-initialized` | Marker (as above) |
| same store | `app-state` | Original from older versions |
| same store | `app-state-v2-recovery-*` | Recovery copies |

The app picks the newer of the two live copies by their `savedAt` timestamp
(`loadStateAsync` in `src/lib/storage.ts`). A planner is usually a few to a few dozen
kilobytes. The hard ceiling is the browser's localStorage quota (about 5 MB per
origin).

## Hosting

**The previous address has to keep serving the bridge for as long as people might
visit it.** Only a page served from the previous address can read the data stored
there.

GitHub Pages can't serve both addresses. Once a repository has a custom domain, every
github.io path of the project answers with a permanent redirect to that domain, with
the path and query string kept. We checked this against live project sites that have
custom domains. A custom domain on this repository would therefore stop the previous
address from ever running the bridge, and every planner would be stranded.

So the two addresses are served separately:

| Address | Served by | Build |
| --- | --- | --- |
| Previous (github.io) | GitHub Pages, as today, with **no** custom domain | Bridge build (`VITE_BRIDGE=true`), switched on by the repository variable `PLANNER_BRIDGE=on` |
| Permanent | Cloudflare Workers static assets (free, assets only, no server code); see `wrangler.jsonc` | Normal build, base path `/` |

Both builds come from the same commit and the same workflow inputs. The bridge build
loads a small script (about 25 KB) in place of the app.

## The handoff

Browsers isolate storage per site. An embedded frame from the other address sees a
separate, empty, partitioned storage. The handoff therefore needs **two top-level
windows**, one on each address, that talk through `postMessage`.

```
Previous address (bridge tab)                  Permanent address (receiver window)
------------------------------                 ------------------------------------
read all planner data (read-only)
nothing saved? ------------------------------> go to the same page there, at once
already moved, unchanged? -------------------> go to the same page there, at once
show "Move my planner"
click: window.open(permanent/migrate.html#nonce=N)
                                               check: opened by a window? nonce valid?
                          <-- ready(N) ------- postMessage(..., previous origin only)
check origin + source window + N
snapshot = canonical JSON, hash = SHA-256
             ------- offer(N, snapshot, hash, counts) -->   postMessage(..., permanent origin only)
                                               check origin + source window + N
                                               recompute hash; check the shape
                                               store a verbatim safety copy of the snapshot
                                               merge (rules below), write, read back
                          <-- ack(N, hash, counts, outcome) --
check hash + counts
re-read data: changed meanwhile? --> send again (at most 3 rounds)
record "moved" note (hash only)
             ------- done(N) --------------------->  window closes itself
go to the same page there
```

**Why a pop-up and `postMessage`, not the URL.** A planner can be megabytes, far past
what a URL can carry. A URL also lands in browser history and sync. A form POST would
send the planner to a server. Structured `postMessage` between two windows has no
practical size limit and never touches the network. Browsers allow `window.open` only
from a click, so the card has one button. That click is the only interaction asked of
anyone who has a planner.

**Exact-origin checks, both ways.** Each side accepts a message only when
`event.origin` is exactly the other address and `event.source` is exactly the
window it is talking to. It also checks the one-time 128-bit nonce. Each side sends
only with an explicit `targetOrigin`, so the browser drops a message if the other
window has navigated anywhere else. The receiver refuses to work when it has no
opener, is framed, or was opened without a valid nonce. The nonce is removed from the
receiver's URL as soon as it is read. Neither page loads a third-party script. The
receiver page (`/migrate.html`) must **not** send a restrictive
`Cross-Origin-Opener-Policy`, because that would cut the link between the two
windows. `public/_headers` gives every other page of the permanent address
`same-origin` and resets the receiver to `unsafe-none`. A side effect is wanted:
a planner page on the permanent address can't keep a link to a receiver it opens
itself, so the receiver sees no opener and does nothing. Both pages also carry a
strict Content-Security-Policy. The bridge carries it as a `<meta>` tag, because
GitHub Pages can't send headers. `e2e-move/headers.spec.ts` runs a full move
under both policies.

**Verified receipt.** The bridge sends the snapshot as canonical JSON (keys sorted)
along with its SHA-256 and the entry counts. The receiver recomputes the hash and
writes. It then reads storage back and checks the safety copy and the live planner
before replying. The counts in the receipt are counted by the receiver from the safety
copy as read back from its own storage, not copied from the offer. The bridge counts
the move as done only when the receipt's hash and counts match what it sent, and only
if its own data has not changed since.

## Merge rules at the permanent address

The receiver resolves both sides the same way the app's loader does (newer v2 copy,
else the newest older-version copy promoted to v2; a reset marker means "no planner").
It then decides as follows (`decideMerge` in `src/migration/merge.ts`, with unit tests
in `src/migration/__tests__/merge.test.ts`):

| Already here | Arriving | Result |
| --- | --- | --- |
| nothing | planner | Arriving planner becomes live |
| planner | newer planner | Arriving becomes live; the one here is kept as a copy |
| planner | older or same-time planner | **Kept as is**; the arriving one is kept as a copy |
| planner | same data (only timestamps differ) | No change |
| sample planner | real planner | Real one becomes live; sample kept as a copy |
| planner | unreadable data | Kept as is; the arriving data stays in the safety copy |
| nothing | unreadable data | Copied verbatim, so the app's recovery screen handles it exactly as before |
| anything | no planner | No change |

On top of those rules:

- A winner's `savedAt` is set strictly above the planner it replaces. The app's
  loader and its cross-tab sync then both adopt it, and an already-open tab can't
  write the older planner back.
- Supporting entries (recovery copies, reminders, older-version originals once they
  are inert) are copied only where nothing exists yet. They never overwrite.
- Writes go in a fixed order: the safety copy, then the live planner (and the copy of
  any planner it replaces), then supporting entries. Near the ~5 MB localStorage
  quota the live planner therefore always lands first. A supporting entry that does
  not fit is skipped rather than failing the move; it stays in the safety copy below.
- Every accepted snapshot is first stored verbatim as an IndexedDB record
  `moved-snapshot-<hash>`. Whatever the merge decides, the full original stays at the
  permanent address too.
- Received hashes are remembered (`schedule-planner-moved-in-v1`), so the same
  snapshot arriving again is a no-op.
- When a copy is kept, the app says so once, with a button to download that copy as a
  backup file (`src/migration/moveNotice.ts`).

## Edge cases

| Case | Behaviour |
| --- | --- |
| No saved planner | Sent on at once (`location.replace`), path, query and fragment kept |
| Deep link `/schedule-planner/x?y#z` | Lands on `/x?y#z` at the permanent address |
| Comes back to the old address later, data unchanged | Bridge sees its "moved" note matches the data: sent on at once, nothing sent again |
| A stale tab of the old app saves after the move | The data no longer matches the note, so the next visit offers the move again; the newer planner wins and the other is kept as a copy |
| Data changes while it is being moved | The bridge re-reads after the receipt and sends again (up to 3 rounds) so the note always matches what is stored |
| Pop-up blocked | Explains how to allow it; offers "Download a backup instead" (the existing restore path imports it) |
| Window closed, network error, or no answer in 20 s | Error with "Try again"; nothing at the previous address was changed |
| Bridge loaded inside a frame | Does nothing except show a link that opens the permanent address at the top level |
| IndexedDB fails at the previous address | The planner is moved from localStorage, where the app keeps a full copy |
| Reset at the previous address, recovery copies still there | The move is offered for those copies, so they are not left behind |
| Storage blocked at the previous address | Nothing can be read, so the visitor is sent on |
| A bridge build served on the permanent address by mistake | It shows a short "being updated" note instead of redirecting to itself |

## Rollout sequence

Each step can be undone on its own, and no step deletes data.

1. **Ship this code** (no visible change). The repository variable is unset, so the
   previous address keeps serving the full app. The app gains a receiver page that
   does nothing unless the bridge opens it. *Rollback:* revert the commit.
2. **Bring up the permanent address** (build with base `/`, deploy the Worker, attach
   the domain). Check that it serves the app and `migrate.html`. *Rollback:* detach
   the domain or delete the Worker. Nobody is sent there yet.
3. **Switch the previous address to the bridge** (set `PLANNER_BRIDGE=on` and re-run
   the Pages workflow; `verify-bridge` confirms the live commit). *Rollback:* unset
   the variable and re-run. The full app returns with every planner it held before
   the switch still in place, because the bridge never deletes anything. Changes
   people made at the permanent address after moving do **not** come back with a
   rollback: they stay saved at the permanent address only, and the previous address
   shows the planner as it was when they moved.
4. **Keep the bridge running indefinitely.** It costs nothing, and someone returning
   after months still gets their planner moved.

## What visitors see

- **No saved planner:** an instant redirect.
- **A saved planner:** a short card: "Schedule Planner has a permanent address", one
  button "Move my planner", then a small window that opens and closes on its own in
  about a second, and the same page at the permanent address with the planner loaded.
- **Later visits to the old address:** an instant redirect.

## Testing

- Merge, resolution and URL-mapping rules: `npm test` (`src/migration/__tests__`).
- End to end: `npm run test:move` builds the full app and the bridge for a local
  "previous address" (`127.0.0.1:4301/schedule-planner/`) and the app for a local
  "permanent address" (`localhost:4302/`). It then runs every case above in Chromium,
  Firefox and WebKit (`e2e-move/`).
- Speed: `npm run bench:move` times each stage of a move (card shown, click,
  receiver ready, offer, hash, writes, receipt, app loaded, planner rendered) in a
  cold headless browser against the local test servers; `-- --live` runs it against
  the real addresses with a throwaway synthetic planner in a fresh browser context.
