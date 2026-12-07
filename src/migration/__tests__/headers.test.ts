import { describe, it, expect } from 'vitest'
import headersText from '../../../public/_headers?raw'
import { headersFor, parseHeaders } from '../../../scripts/staticHeaders'
import { MOVE_PAGE_CSS } from '../ui'

const rules = parseHeaders(headersText)

async function sha256Base64(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
}

function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const [name, ...values] = d.split(/\s+/)
        return [name, values]
      }),
  )
}

describe('permanent address response headers (public/_headers)', () => {
  it('allows the move page style by its exact hash, and nothing inline otherwise', async () => {
    const csp = directives(headersFor(rules, '/migrate.html')['content-security-policy'])
    expect(csp.get('style-src')).toContain(`'sha256-${await sha256Base64(MOVE_PAGE_CSS)}'`)
    for (const name of ['script-src', 'style-src', 'default-src']) {
      expect(csp.get(name)?.join(' ')).not.toMatch(/unsafe-inline|unsafe-eval|\*/)
    }
    expect(csp.get('default-src')).toEqual(["'none'"])
    expect(csp.get('script-src')).toEqual(["'self'"])
    expect(csp.get('frame-ancestors')).toEqual(["'none'"])
    expect(csp.get('object-src')).toEqual(["'none'"])
    expect(csp.get('base-uri')).toEqual(["'none'"])
  })

  it('isolates the app with COOP but leaves the receiver linked to its opener', () => {
    expect(headersFor(rules, '/')['cross-origin-opener-policy']).toBe('same-origin')
    expect(headersFor(rules, '/some/deep/link')['cross-origin-opener-policy']).toBe('same-origin')
    expect(headersFor(rules, '/migrate.html')['cross-origin-opener-policy']).toBe('unsafe-none')
  })

  it('sends the hardening headers on every path', () => {
    for (const path of ['/', '/migrate.html', '/version.json', '/assets/main-abc123.js', '/x/y']) {
      const h = headersFor(rules, path)
      expect(h['strict-transport-security']).toMatch(/^max-age=\d{8,}; includeSubDomains$/)
      expect(h['x-content-type-options']).toBe('nosniff')
      expect(h['x-frame-options']).toBe('DENY')
      expect(h['referrer-policy']).toBe('no-referrer')
      expect(h['permissions-policy']).toContain('camera=()')
      expect(h['permissions-policy']).toContain('clipboard-write=(self)')
      expect(h['content-security-policy']).toBeTruthy()
    }
  })

  it('caches hashed assets for good and makes pages and version.json revalidate', () => {
    expect(headersFor(rules, '/assets/main-abc123.js')['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    )
    expect(headersFor(rules, '/assets/main-abc123.css')['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    )
    for (const path of ['/', '/index.html', '/migrate.html', '/version.json', '/some/deep/link']) {
      expect(headersFor(rules, path)['cache-control']).toBe('no-cache')
    }
  })
})

describe('parseHeaders / headersFor', () => {
  it('applies rules in order, detaches, and joins repeated headers', () => {
    const r = parseHeaders('# c\n/*\n  A: 1\n  B: x\n/p/*\n  ! A\n  A: 2\n  B: y\n')
    expect(headersFor(r, '/p/q')).toEqual({ a: '2', b: 'x, y' })
    expect(headersFor(r, '/other')).toEqual({ a: '1', b: 'x' })
  })

  it('rejects malformed lines', () => {
    expect(() => parseHeaders('  A: 1\n')).toThrow()
    expect(() => parseHeaders('/*\n  nonsense\n')).toThrow()
  })
})
