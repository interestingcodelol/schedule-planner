import { describe, it, expect } from 'vitest'
import type { AppState } from '../../lib/types'
import { defaultPolicy } from '../../lib/defaultPolicy'
import {
  canonicalJson,
  countEntries,
  decideMerge,
  hasRecoveryCopies,
  isSnapshot,
  resolveSnapshot,
  sameContent,
  targetUrl,
  winnerSavedAt,
  type Resolved,
  type Snapshot,
} from '../merge'
import { SOURCE_ORIGIN, TARGET_ORIGIN, isTargetOrigin } from '../config'

function makeState(savedAt: number | undefined, name = 'Test User', extra: Partial<AppState> = {}): AppState {
  return {
    profile: {
      displayName: name,
      hireDate: '2023-01-01',
      currentVacationHours: 40,
      currentSickHours: 20,
      currentBankHours: 0,
      lastPaydayDate: '2025-12-12',
      lastSyncDate: '2025-12-12',
      timezone: 'UTC',
    },
    policy: { ...defaultPolicy },
    plannedVacations: [],
    bankHoursLog: [],
    theme: 'dark',
    showTour: false,
    version: 2,
    ...(savedAt === undefined ? {} : { savedAt }),
    ...extra,
  }
}

function snap(local: Record<string, string> = {}, idb: Record<string, unknown> = {}): Snapshot {
  return { format: 'schedule-planner-move', v: 1, local, idb }
}

const V2 = 'schedule-planner-state-v2'
const V1 = 'schedule-planner-state-v1'
const OLDEST = 'leave-lens-state-v1'
const state = (s: AppState): Resolved => ({ kind: 'state', state: s })
const none: Resolved = { kind: 'none' }
const unreadable: Resolved = { kind: 'unreadable' }

describe('canonicalJson', () => {
  it('serialises equal data identically regardless of key order', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: 2 } }))
      .toBe(canonicalJson({ a: { c: 2, d: [1, { y: 2, z: 1 }] }, b: 1 }))
  })
  it('drops undefined fields the way JSON storage does', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}')
  })
})

describe('isSnapshot', () => {
  it('accepts a well-formed snapshot', () => {
    expect(isSnapshot(snap({ [V2]: '{}' }, { 'app-state-v2': {} }))).toBe(true)
  })
  it('rejects keys from other apps on the same host', () => {
    expect(isSnapshot(snap({ 'some-other-site': 'x' }))).toBe(false)
  })
  it('rejects the move bookkeeping keys and archive records', () => {
    expect(isSnapshot(snap({ 'schedule-planner-moved-out-v1': '{}' }))).toBe(false)
    expect(isSnapshot(snap({}, { 'moved-snapshot-abc': 'x' }))).toBe(false)
  })
  it('rejects non-string localStorage values and wrong formats', () => {
    expect(isSnapshot({ ...snap(), local: { [V2]: 5 } })).toBe(false)
    expect(isSnapshot({ ...snap(), v: 2 })).toBe(false)
    expect(isSnapshot(null)).toBe(false)
  })
})

describe('resolveSnapshot (mirrors the app loader)', () => {
  it('finds nothing in an unused browser', () => {
    expect(resolveSnapshot(snap())).toEqual(none)
  })
  it('uses the v2 localStorage copy', () => {
    const s = makeState(5)
    expect(resolveSnapshot(snap({ [V2]: JSON.stringify(s) }))).toEqual(state(s))
  })
  it('picks the newer of the two v2 copies', () => {
    const older = makeState(5, 'Older')
    const newer = makeState(9, 'Newer')
    expect(resolveSnapshot(snap({ [V2]: JSON.stringify(older) }, { 'app-state-v2': newer }))).toEqual(state(newer))
    expect(resolveSnapshot(snap({ [V2]: JSON.stringify(newer) }, { 'app-state-v2': older }))).toEqual(state(newer))
  })
  it('falls back to the usable copy when the other is damaged', () => {
    const good = makeState(5)
    expect(resolveSnapshot(snap({ [V2]: '{broken' }, { 'app-state-v2': good }))).toEqual(state(good))
  })
  it('treats data from a newer app version as unreadable, not as missing', () => {
    const future = { ...makeState(5), version: 99 }
    expect(resolveSnapshot(snap({ [V2]: JSON.stringify(future) }))).toEqual(unreadable)
    expect(resolveSnapshot(snap({ [V2]: JSON.stringify(makeState(9)) }, { 'app-state-v2': future }))).toEqual(unreadable)
  })
  it('treats a damaged v2 copy with nothing usable as unreadable', () => {
    expect(resolveSnapshot(snap({ [V2]: '{broken' }))).toEqual(unreadable)
  })
  it('respects a reset: the marker stops legacy copies from coming back', () => {
    const legacy = { ...makeState(5), version: 1 }
    expect(resolveSnapshot(snap({ 'schedule-planner-v2-initialized': 'true', [V1]: JSON.stringify(legacy) }))).toEqual(none)
    expect(resolveSnapshot(snap({}, { 'schema-v2-initialized': true, 'app-state': legacy }))).toEqual(none)
  })
  it('promotes the newest legacy copy to the current version', () => {
    const a = { ...makeState(3, 'Oldest key'), version: 1 }
    const b = { ...makeState(7, 'Legacy IDB'), version: 1 }
    const c = { ...makeState(5, 'v1 key'), version: 1 }
    const r = resolveSnapshot(snap({ [OLDEST]: JSON.stringify(a), [V1]: JSON.stringify(c) }, { 'app-state': b }))
    expect(r.kind).toBe('state')
    if (r.kind === 'state') {
      expect(r.state.profile.displayName).toBe('Legacy IDB')
      expect(r.state.version).toBe(2)
    }
  })
  it('treats unusable legacy data as unreadable so it still moves verbatim', () => {
    expect(resolveSnapshot(snap({ [V1]: 'not json' }))).toEqual(unreadable)
  })
  it('ignores supporting keys that are not a planner', () => {
    expect(resolveSnapshot(snap({ 'schedule-planner-changelog-seen': 'x', 'schedule-planner-last-export': '2026-01-01' }))).toEqual(none)
  })
})

describe('decideMerge', () => {
  const here = makeState(100, 'Here')
  const arrivingNewer = makeState(200, 'Arriving')
  const arrivingOlder = makeState(50, 'Arriving')

  it('does nothing when no planner arrives', () => {
    expect(decideMerge(state(here), none)).toEqual({ action: 'nothing' })
    expect(decideMerge(none, none)).toEqual({ action: 'nothing' })
  })
  it('moves the planner into an empty permanent address', () => {
    expect(decideMerge(none, state(arrivingOlder))).toEqual({ action: 'use-incoming', stash: null })
  })
  it('replaces an older planner only with a newer one, keeping the older as a copy', () => {
    expect(decideMerge(state(here), state(arrivingNewer))).toEqual({ action: 'use-incoming', stash: 'destination' })
  })
  it('never overwrites a newer planner already here; keeps the arriving one as a copy', () => {
    expect(decideMerge(state(here), state(arrivingOlder))).toEqual({ action: 'keep-destination', stash: 'incoming' })
  })
  it('keeps the planner here on a timestamp tie', () => {
    expect(decideMerge(state(here), state(makeState(100, 'Arriving')))).toEqual({ action: 'keep-destination', stash: 'incoming' })
  })
  it('treats missing timestamps as oldest', () => {
    expect(decideMerge(state(makeState(undefined, 'Here')), state(makeState(1, 'Arriving')))).toEqual({ action: 'use-incoming', stash: 'destination' })
    expect(decideMerge(state(makeState(1, 'Here')), state(makeState(undefined, 'Arriving')))).toEqual({ action: 'keep-destination', stash: 'incoming' })
  })
  it('recognises identical data that differs only in bookkeeping', () => {
    expect(decideMerge(state(here), state({ ...here, savedAt: 999, version: 1 }))).toEqual({ action: 'same' })
  })
  it('lets the real planner win over the sample planner either way round', () => {
    const demoNewer = makeState(500, 'Demo User')
    const demoOlder = makeState(1, 'Demo User')
    expect(decideMerge(state(demoNewer), state(arrivingOlder))).toEqual({ action: 'use-incoming', stash: 'destination' })
    expect(decideMerge(state(arrivingOlder), state({ ...demoNewer }))).toEqual({ action: 'keep-destination', stash: 'incoming' })
    expect(decideMerge(state(demoOlder), state(makeState(2, 'Demo User', { showTour: true })))).toEqual({ action: 'use-incoming', stash: 'destination' })
  })
  it('copies unreadable data verbatim only into an empty permanent address', () => {
    expect(decideMerge(none, unreadable)).toEqual({ action: 'copy-raw' })
    expect(decideMerge(state(here), unreadable)).toEqual({ action: 'keep-destination', stash: null })
  })
  it('never writes over a damaged planner here', () => {
    expect(decideMerge(unreadable, state(arrivingNewer))).toEqual({ action: 'keep-destination', stash: 'incoming' })
  })
})

describe('winnerSavedAt', () => {
  it('keeps the arriving timestamp when it is already newest', () => {
    expect(winnerSavedAt(makeState(200), state(makeState(100)))).toBe(200)
    expect(winnerSavedAt(makeState(200), none)).toBe(200)
  })
  it('lifts the winner above the planner it replaces so open tabs adopt it', () => {
    expect(winnerSavedAt(makeState(10, 'Real'), state(makeState(500, 'Demo User')))).toBe(501)
    expect(winnerSavedAt(makeState(undefined), none)).toBe(1)
  })
})

describe('sameContent', () => {
  it('ignores savedAt and version only', () => {
    expect(sameContent(makeState(1), makeState(2, 'Test User', { version: 1 }))).toBe(true)
    expect(sameContent(makeState(1), makeState(1, 'Other'))).toBe(false)
  })
})

describe('targetUrl', () => {
  const t = (pathname: string, search = '', hash = '') =>
    targetUrl({ pathname, search, hash }, '/schedule-planner/', 'https://new.example', '/')
  it('maps the app root', () => {
    expect(t('/schedule-planner/')).toBe('https://new.example/')
    expect(t('/schedule-planner')).toBe('https://new.example/')
  })
  it('keeps deep paths, query strings and fragments', () => {
    expect(t('/schedule-planner/some/page', '?a=1&b=2', '#day-2026-01-02')).toBe('https://new.example/some/page?a=1&b=2#day-2026-01-02')
  })
  it('drops the index and 404 fallback file names', () => {
    expect(t('/schedule-planner/index.html', '?x=1')).toBe('https://new.example/?x=1')
    expect(t('/schedule-planner/404.html')).toBe('https://new.example/')
  })
  it('sends paths outside the app to the app root', () => {
    expect(t('/elsewhere/page')).toBe('https://new.example/')
  })
})

describe('countEntries', () => {
  it('counts each store separately', () => {
    const snap: Snapshot = {
      format: 'schedule-planner-move',
      v: 1,
      local: { 'schedule-planner-state-v2': '{}', 'schedule-planner-changelog-seen': 'x' },
      idb: { 'app-state-v2': {} },
    }
    expect(countEntries(snap)).toEqual({ local: 2, idb: 1 })
    expect(countEntries({ ...snap, local: {}, idb: {} })).toEqual({ local: 0, idb: 0 })
  })
})

describe('hasRecoveryCopies', () => {
  const snap = (local: Record<string, string>, idb: Record<string, unknown> = {}): Snapshot =>
    ({ format: 'schedule-planner-move', v: 1, local, idb })
  it('finds the app recovery copies in either store', () => {
    expect(hasRecoveryCopies(snap({ 'schedule-planner-state-v2-recovery-1-abc': '{}' }))).toBe(true)
    expect(hasRecoveryCopies(snap({}, { 'app-state-v2-recovery-1-x': {} }))).toBe(true)
    expect(hasRecoveryCopies(snap({ 'schedule-planner-state-v2-recovery-1-moved-u': '{}' }))).toBe(true)
  })
  it('ignores markers and settings left after a reset', () => {
    expect(hasRecoveryCopies(snap({ 'schedule-planner-v2-initialized': 'true', 'schedule-planner-changelog-seen': 'x' }))).toBe(false)
    expect(hasRecoveryCopies(snap({}))).toBe(false)
  })
})

describe('isTargetOrigin', () => {
  it('matches only the permanent address origin, however it is written', () => {
    expect(isTargetOrigin(TARGET_ORIGIN)).toBe(true)
    expect(isTargetOrigin(`${TARGET_ORIGIN}/`)).toBe(true)
    expect(isTargetOrigin(SOURCE_ORIGIN)).toBe(false)
    expect(isTargetOrigin('not a url')).toBe(false)
  })
})
