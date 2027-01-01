# Linked devices

One plan on a phone and a computer, without an account. The planner works fully without it; nothing leaves the browser
until somebody links a device.

## Parts

- `src/linking/`: everything in the browser. `merge.ts` and `ledger.ts` bring two plans together, `engine.ts` sends,
  receives and links, `secret.ts` locks and unlocks, `LinkingPanel.tsx` is Settings, Devices, `JoinScreen.tsx` is what
  a joining device sees.
- `linking-worker/`: the small server (one Cloudflare Worker with Durable Objects), deployed apart from the planner. It
  answers only `/link/*` on the planner's own address.

## What the server can and can't see

It stores an unreadable copy of the plan (rounded up in size), its version number, and per device a hashed pass, an
unreadable name and the day it last called. It writes no logs. While a call is made it sees the internet address, like
every website, and keeps a count per address in memory for the day.

It never gets the key. The key travels in the note a code opens: the scanned picture carries 128 random bits of its
own; the typed code has 50 bits and 300,000 rounds of PBKDF2. Somebody who runs the server and keeps what passes by
could go on guessing a typed code later. That is about 10^15 slow guesses; a scanned one is out of reach.

A code works once, for ten minutes, for one device. Every device has its own pass, so unlinking one shuts it out at
once. It keeps the plan it had and the old key, but the server gives it nothing any more.

## Merging

Every device keeps the last plan both sides had and compares both sides with it. Clocks decide nothing.

- Entries are merged one by one; what reached the server first wins a clash, and the person is told.
- Hours: balance = earned + typed + banked - taken. `earned` changes only by paydays and payouts, which every device
  works out itself. The lists of typed, banked and taken hours are merged; the balance follows from them. That is why
  a balance typed in Settings is noted in `balanceEdits` (see `updateProfile` in `App.tsx`).
- Each send has an id that travels along, so a device recognizes its own send when the answer got lost.
- A plan this version can't make sense of is left alone ("refresh this page"), never overwritten.

## Limits

256 KB a plan, 8 devices, 300 changes and 2,000 calls a plan a day, 200 new plans a day (20 from one place), 5,000
plans in all, 3,000 calls a day from one place, and 15,000 calls a day for everybody: then linking rests until
midnight UTC and every device keeps working by itself. A copy nobody opens for a year is deleted; a copy nobody joined
goes five minutes after its code.

Calls the server refuses still count toward the account's free 100,000 a day, which other sites share. The speed limit
below comes first: what it blocks never reaches the server and doesn't count.

## Deploying

The speed limit, on the zone `koenvandenbrand.com` (the free plan has one): when `http.request.uri.path` starts with
`/link/` and the host is `planner.koenvandenbrand.com`, more than 20 requests in 10 seconds from one IP address: block
for 10 seconds. It has to be there before the server is.

The server: `npx wrangler deploy -c linking-worker/wrangler.jsonc`. The planner itself is deployed apart from it.

Two things in the planner belong to it: `connect-src` in `public/_headers` names `wss://planner.koenvandenbrand.com`
(older Safari does not count the live line as `'self'`), and the offline worker leaves `/link/*` alone. A build with
`VITE_LINKING=off` shows nothing of linking; the previous address is built that way.

Turn it off: set `LINKING` to `off` on the Worker, or remove its route. Devices then say that linking takes a break.

## Tests

`npm test` covers merging and the screens. The server and whole devices, in Cloudflare's own runtime on your computer:
`npx vitest run -c linking-worker/vitest.config.ts`. `SEEDS=50 SEED=1000` in front plays more made-up lives.

## Networks that block the open line

Some networks (work, hotels) let pages load but not WebSockets. Linking then asks the server itself: every 10 seconds
while somebody is busy with the plan, every minute after two quiet minutes, and at once when the planner comes to the
front.
