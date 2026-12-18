// Bumps every pinned version in the root catalogs and the workspace package.json files.
// Usage: bun .claude/skills/update-deps/scripts/bump-latest.ts [--write] [--min-age-days N]
// Without --write it only prints the plan. N defaults to 3, like ~/.bunfig.toml; 0 means the true latest.
import { $, Glob, semver } from 'bun'

// Majors held back on purpose: see "Majors to hold back" in SKILL.md. Re-check them each run.
const HOLD: Record<string, string> = {
  'typescript': '~6.0',
  '@simplewebauthn/server': '^13',
  'temporal-polyfill': '~0.3',
  'crx': '^5',
}

const write = process.argv.includes('--write')
const ageArg = process.argv.indexOf('--min-age-days')
const minAgeDays = ageArg === -1 ? 3 : Number(process.argv[ageArg + 1])
const cutoff = Date.now() - minAgeDays * 86_400_000

const root = (await $`git rev-parse --show-toplevel`.text()).trim()
const files = ['package.json', 'test/package.json', ...new Glob('{apps,packages}/*/package.json').scanSync(root)]

const cache = new Map<string, string | undefined>()
async function pick(name: string) {
  if (cache.has(name)) return cache.get(name)
  const times = JSON.parse(await $`npm view ${name} time --json`.quiet().text()) as Record<string, string>
  const candidates = Object.entries(times)
    .filter(([v, t]) => /^\d+\.\d+\.\d+$/.test(v) && Date.parse(t) <= cutoff)
    .filter(([v]) => !HOLD[name] || semver.satisfies(v, HOLD[name]))
    .map(([v]) => v)
    .sort(semver.order)
  cache.set(name, candidates.at(-1))
  return candidates.at(-1)
}

for (const rel of files) {
  const path = `${root}/${rel}`
  const pkg = await Bun.file(path).json()
  const blocks: Array<[string, Record<string, string>]> = []
  for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'overrides']) {
    if (pkg[key]) blocks.push([key, pkg[key]])
  }
  if (pkg.workspaces?.catalog) blocks.push(['catalog', pkg.workspaces.catalog])
  for (const [n, c] of Object.entries(pkg.workspaces?.catalogs ?? {})) blocks.push([`catalog:${n}`, c as Record<string, string>])

  let changed = false
  for (const [block, deps] of blocks) {
    for (const [name, spec] of Object.entries(deps)) {
      const m = typeof spec === 'string' ? spec.match(/^([\^~]?)(\d+\.\d+\.\d+)$/) : null
      if (!m) continue // catalog:, workspace:, tags and ranges stay as they are
      const to = await pick(name)
      if (!to || semver.order(to, m[2]) <= 0) continue
      deps[name] = `${m[1]}${to}`
      changed = true
      console.log(`${rel} ${block} ${name}: ${spec} -> ${deps[name]}`)
    }
  }
  if (write && changed) await Bun.write(path, `${JSON.stringify(pkg, null, 2)}\n`)
}
