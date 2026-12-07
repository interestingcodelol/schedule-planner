#!/usr/bin/env node
// Deploys the permanent address (Cloudflare Workers static assets) from a
// clean, up-to-date main, then verifies it live. See README "Deploying".
//
//   npm run deploy               build, deploy, verify
//   npm run deploy -- --dry-run  build and let wrangler validate, deploy nothing
//
// Refuses to run on anything but a clean checkout of exactly
// origin/main, so what is live is always a reviewed commit, and version.json
// names that commit for anyone to check.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const dryRun = process.argv.includes('--dry-run')
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim()
const run = (cmd, a) => {
  console.log(`\n> ${cmd} ${a.join(' ')}`)
  const r = spawnSync(cmd, a, { stdio: 'inherit', shell: process.platform === 'win32' })
  if (r.status !== 0) {
    console.error(`\n${cmd} ${a[0] ?? ''} failed (exit ${r.status}). Nothing further was done.`)
    process.exit(r.status ?? 1)
  }
}
const stop = (msg) => {
  console.error(`Not deploying: ${msg}`)
  process.exit(1)
}

if (git('status', '--porcelain')) stop('the working tree has uncommitted or untracked files.')
git('fetch', '--quiet', 'origin', 'main')
const head = git('rev-parse', 'HEAD')
// Any checkout works (main, or a detached worktree) as long as it is
// exactly the reviewed tip of origin/main.
if (head !== git('rev-parse', 'origin/main'))
  stop('HEAD is not identical to origin/main (check out main and pull first).')

run('npm', ['ci', '--no-audit', '--no-fund'])
run('npm', ['run', 'build'])
const built = JSON.parse(readFileSync('dist/version.json', 'utf8')).commit
if (built !== head) stop(`dist/version.json says ${built}, expected ${head}.`)

if (dryRun) {
  run('npx', ['wrangler', 'deploy', '--dry-run'])
  console.log('\nDry run only: nothing was deployed.')
  process.exit(0)
}

run('npx', ['wrangler', 'deploy'])
run('node', ['scripts/verify-live.mjs', '--commit', head])
console.log(
  `\nDeployed ${head}. To roll back: npx wrangler deployments list, then npx wrangler rollback <version-id> (README "Rolling back").`,
)
