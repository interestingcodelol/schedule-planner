/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { headersFor, parseHeaders } from './scripts/staticHeaders.ts'
import { serviceWorkerSource } from './scripts/serviceWorker.ts'
import { MOVE_PAGE_CSS } from './src/migration/ui.ts'

// Single build ID shared between the JS bundle and version.json
const BUILD_ID = Date.now().toString(36)

/** The commit this build came from, so a live check can prove what is
 *  deployed. CI sets GITHUB_SHA; a local build (the permanent address is
 *  deployed from one) asks git, and marks a build from uncommitted changes
 *  as such rather than claiming a commit it does not match. */
function buildCommit(): string | null {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' }).trim()
    return dirty ? `${sha}-dirty` : sha
  } catch {
    return null
  }
}

function versionPlugin(): Plugin {
  return {
    name: 'version-json',
    writeBundle(options) {
      const outDir = options.dir || 'dist'
      writeFileSync(
        resolve(outDir, 'version.json'),
        JSON.stringify({ v: BUILD_ID, commit: buildCommit() }),
      )
    },
  }
}

/** Lists the built files for the worker that opens the planner offline. The
 *  bridge build gets none: the previous address must never keep an old copy. */
function offlinePlugin(): Plugin {
  return {
    name: 'offline-worker',
    writeBundle(options) {
      if (BRIDGE) return
      const outDir = options.dir || 'dist'
      const files = readdirSync(resolve(outDir, 'assets')).filter((f) => /\.(js|css|woff2)$/.test(f)).sort()
      writeFileSync(resolve(outDir, 'sw.js'), serviceWorkerSource(BUILD_ID, files.map((f) => `./assets/${f}`)))
    },
  }
}

/** `vite preview` serves dist/_headers the way the permanent address does,
 *  so the browser tests run under the production CSP, COOP and caching. */
function previewHeadersPlugin(): Plugin {
  return {
    name: 'preview-static-headers',
    configurePreviewServer(server) {
      const file = join(server.config.root, server.config.build.outDir, '_headers')
      if (!existsSync(file)) return
      const rules = parseHeaders(readFileSync(file, 'utf8'))
      const base = server.config.base
      server.middlewares.use((req, res, next) => {
        const path = new URL(req.url ?? '/', 'http://preview').pathname
        const rel = path.startsWith(base) ? `/${path.slice(base.length)}` : path
        for (const [name, value] of Object.entries(headersFor(rules, rel))) res.setHeader(name, value)
        next()
      })
    },
  }
}

// Bridge build (VITE_BRIDGE=true): what the previous address serves once the
// planner has a permanent address. index.html then loads the small bridge
// script instead of the app. See docs/address-migration.md.
const BRIDGE = process.env.VITE_BRIDGE === 'true'

function bridgeEntryPlugin(): Plugin {
  return {
    name: 'bridge-entry',
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        if (!BRIDGE || !ctx.filename.endsWith('index.html')) return html
        const swapped = html
          .replace(/^.*<!-- app only -->\n/gm, '')
          .replace('/src/main.tsx', '/src/migration/bridgeMain.ts')
        if (!swapped.includes('bridgeMain')) throw new Error('bridge build: app entry not found in index.html')
        // GitHub Pages cannot send response headers, so the bridge carries its
        // policy in a <meta> tag: its own scripts only, its one <style> by
        // hash, no network requests at all. (frame-ancestors cannot be set
        // this way; the bridge refuses to run inside a frame instead.)
        const styleHash = createHash('sha256').update(MOVE_PAGE_CSS, 'utf8').digest('base64')
        const policy = [
          "default-src 'none'",
          "script-src 'self'",
          `style-src 'sha256-${styleHash}'`,
          'img-src data:',
          "connect-src 'none'",
          "base-uri 'none'",
          "form-action 'none'",
          "object-src 'none'",
        ].join('; ')
        const withPolicy = swapped.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`)
        if (withPolicy === swapped) throw new Error('bridge build: charset meta not found for the CSP')
        return withPolicy
      },
    },
  }
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  define: {
    __BUILD_ID__: JSON.stringify(BUILD_ID),
  },
  plugins: [react(), tailwindcss(), versionPlugin(), offlinePlugin(), bridgeEntryPlugin(), previewHeadersPlugin()],
  build: {
    rollupOptions: {
      // migrate.html receives a planner on the permanent address.
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        migrate: fileURLToPath(new URL('./migrate.html', import.meta.url)),
      },
    },
  },
  test: {
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test-setup.ts',
  },
})
