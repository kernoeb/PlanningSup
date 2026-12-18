import { describe, expect, it } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const files = [join(root, '.bun-version'), join(root, 'Dockerfile')]

// CI passes .bun-version as a build argument, but Dokploy dev and a plain `docker build`
// use the Dockerfile default. Skipped inside the image, which has neither file: CI checks it in `prepare`.
describe('Bun version', () => {
  it.skipIf(!files.every(f => existsSync(f)))('the Dockerfile default matches .bun-version', () => {
    const pinned = readFileSync(join(root, '.bun-version'), 'utf8').trim()
    const dockerfile = readFileSync(join(root, 'Dockerfile'), 'utf8')
    expect(dockerfile.match(/^ARG BUN_VERSION=(\S+)$/m)?.[1]).toBe(pinned)
  })
})
