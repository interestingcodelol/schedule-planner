import { defineConfig } from 'vitest/config'

// The server's tests run it in Cloudflare's own runtime (it comes with
// wrangler), so they are kept out of the planner's quick `npm test`.
export default defineConfig({
  test: { root: import.meta.dirname, environment: 'node', include: ['__tests__/*.test.{mjs,ts}'], testTimeout: 20_000 },
})
