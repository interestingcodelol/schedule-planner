/** Where the planner lives, before and after the move to its permanent
 *  address. Build-time variables override the production defaults so the
 *  end-to-end tests can run both sides on local ports.
 *
 *  - SOURCE: the previous address. It serves the bridge build and is the
 *    only origin the receiver accepts data from.
 *  - TARGET: the permanent address. It is the only origin the bridge sends
 *    data to, and where every visitor is sent afterwards. */

const DEFAULT_SOURCE_ORIGIN = 'https://interestingcodelol.github.io'
const DEFAULT_SOURCE_BASE = '/schedule-planner/'
const DEFAULT_TARGET_ORIGIN = 'https://planner.koenvandenbrand.com'
const DEFAULT_TARGET_BASE = '/'

function origin(value: string | undefined, fallback: string): string {
  // `new URL().origin` normalises case, default ports and trailing slashes so
  // the exact-origin comparisons below can never be fooled by formatting.
  return new URL(value && value.trim() ? value.trim() : fallback).origin
}

function base(value: string | undefined, fallback: string): string {
  let b = value && value.trim() ? value.trim() : fallback
  if (!b.startsWith('/')) b = `/${b}`
  if (!b.endsWith('/')) b = `${b}/`
  return b
}

export const SOURCE_ORIGIN = origin(import.meta.env.VITE_MOVE_SOURCE_ORIGIN, DEFAULT_SOURCE_ORIGIN)
export const SOURCE_BASE = base(import.meta.env.VITE_MOVE_SOURCE_BASE, DEFAULT_SOURCE_BASE)
export const TARGET_ORIGIN = origin(import.meta.env.VITE_MOVE_TARGET_ORIGIN, DEFAULT_TARGET_ORIGIN)
export const TARGET_BASE = base(import.meta.env.VITE_MOVE_TARGET_BASE, DEFAULT_TARGET_BASE)

/** True on the permanent address itself. The bridge checks this so a bridge
 *  build deployed there by mistake can never redirect to itself. */
export function isTargetOrigin(origin: string): boolean {
  try {
    return new URL(origin).origin === TARGET_ORIGIN
  } catch {
    return false
  }
}

/** The page on the permanent address that receives the planner. */
export const RECEIVER_PATH = `${TARGET_BASE}migrate.html`
