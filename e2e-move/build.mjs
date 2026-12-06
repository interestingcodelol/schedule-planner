// Build the three sites the address-move tests serve (see serve.mjs):
//   .move-e2e/old-app     the full app at the previous address (before the switch)
//   .move-e2e/old-bridge  the bridge build at the previous address
//   .move-e2e/new         the full app at the permanent address
import { spawnSync } from 'node:child_process'

const common = {
  VITE_MOVE_SOURCE_ORIGIN: 'http://127.0.0.1:4301',
  VITE_MOVE_SOURCE_BASE: '/schedule-planner/',
  VITE_MOVE_TARGET_ORIGIN: 'http://localhost:4302',
  VITE_MOVE_TARGET_BASE: '/',
}

const builds = [
  { out: '.move-e2e/old-app', env: { VITE_BASE_PATH: '/schedule-planner/' } },
  { out: '.move-e2e/old-bridge', env: { VITE_BASE_PATH: '/schedule-planner/', VITE_BRIDGE: 'true' } },
  { out: '.move-e2e/new', env: { VITE_BASE_PATH: '/' } },
]

for (const { out, env } of builds) {
  const result = spawnSync('npx', ['vite', 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'warn'], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...common, ...env },
  })
  if (result.status !== 0) process.exit(result.status ?? 1)
  console.log(`built ${out}`)
}
