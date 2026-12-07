/** Applies a Cloudflare `_headers` file the way Workers static assets does,
 *  for the local servers the tests use (`vite preview` and the address-move
 *  test servers). The tests then run against the same response headers as
 *  the permanent address: CSP, COOP and caching included.
 *
 *  Supported subset (all this project uses): path patterns with `*` (any
 *  characters, including `/`), `Name: value` lines, `! Name` to detach a
 *  header added by an earlier rule, comments and blank lines. Rules apply in
 *  file order; a header set by several matching rules is joined with `, `.
 *  See https://developers.cloudflare.com/workers/static-assets/headers/ */

export type HeaderRule = {
  pattern: RegExp
  source: string
  set: Array<[name: string, value: string]>
  detach: string[]
}

export function parseHeaders(text: string): HeaderRule[] {
  const rules: HeaderRule[] = []
  let current: HeaderRule | null = null
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue
    if (!/^\s/.test(raw)) {
      const source = raw.trim()
      const escaped = source.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
      current = { pattern: new RegExp(`^${escaped}$`), source, set: [], detach: [] }
      rules.push(current)
      continue
    }
    if (!current) throw new Error(`_headers: header line before any path: ${raw.trim()}`)
    const line = raw.trim()
    if (line.startsWith('! ')) {
      current.detach.push(line.slice(2).trim().toLowerCase())
      continue
    }
    const colon = line.indexOf(':')
    if (colon <= 0) throw new Error(`_headers: not a header line: ${line}`)
    current.set.push([line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()])
  }
  return rules
}

/** The headers `rules` give `pathname`, lower-case names. */
export function headersFor(rules: HeaderRule[], pathname: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rule of rules) {
    if (!rule.pattern.test(pathname)) continue
    for (const name of rule.detach) delete out[name]
    for (const [name, value] of rule.set) out[name] = name in out ? `${out[name]}, ${value}` : value
  }
  return out
}
