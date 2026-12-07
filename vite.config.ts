/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { writeFileSync } from 'fs'
import { resolve } from 'path'
import { fileURLToPath } from 'url'

// Single build ID shared between the JS bundle and version.json
const BUILD_ID = Date.now().toString(36)

function versionPlugin(): Plugin {
  return {
    name: 'version-json',
    writeBundle(options) {
      const outDir = options.dir || 'dist'
      writeFileSync(
        resolve(outDir, 'version.json'),
        JSON.stringify({ v: BUILD_ID, commit: process.env.GITHUB_SHA ?? null }),
      )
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
        const swapped = html.replace('/src/main.tsx', '/src/migration/bridgeMain.ts')
        if (swapped === html) throw new Error('bridge build: app entry not found in index.html')
        return swapped
      },
    },
  }
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  define: {
    __BUILD_ID__: JSON.stringify(BUILD_ID),
  },
  plugins: [react(), tailwindcss(), versionPlugin(), bridgeEntryPlugin()],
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
