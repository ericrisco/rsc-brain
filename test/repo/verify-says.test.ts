// scripts/verify.sh ends by saying what this machine could not run: a pass with something skipped never reads as a
// whole one. The script itself runs, in a folder of its own, with stand-ins for the tools it calls.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'

function verify(o: { note?: string; database?: boolean; install?: boolean } = {}): {
  status: number | null
  last: string[]
} {
  const dir = mkdtempSync(join(tmpdir(), 'rscb-verify-'))
  try {
    for (const d of ['scripts', 'test/deploy', 'test-results', 'bin'])
      mkdirSync(join(dir, d), { recursive: true })
    copyFileSync(new URL('../../scripts/verify.sh', import.meta.url), join(dir, 'scripts/verify.sh'))
    writeFileSync(join(dir, 'test/deploy/publish.sh'), 'exit 0\n')
    // Left by an earlier run: it must not be taken for this one's.
    writeFileSync(join(dir, 'test-results/not-run.txt'), 'something of yesterday\n')
    const tool = (name: string, body: string) => {
      writeFileSync(join(dir, 'bin', name), `#!/bin/sh\n${body}\n`)
      chmodSync(join(dir, 'bin', name), 0o755)
    }
    tool('npm', 'exit 0')
    tool('node', `case "$*" in *connectionString*) exit ${o.database === false ? 1 : 0} ;; esac`)
    // Two workers each say it.
    tool(
      'npx',
      o.note
        ? `case "$*" in *playwright.config.ts*) for i in 1 2; do echo "${o.note}" >>test-results/not-run.txt; done ;; esac`
        : 'exit 0',
    )
    const { CI: _, ...env } = process.env
    const r = spawnSync('bash', ['scripts/verify.sh'], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...env,
        PATH: `${join(dir, 'bin')}:/usr/bin:/bin`,
        RSC_BRAIN_PG_URL: 'postgres://nobody@127.0.0.1:1/none',
        RSC_BRAIN_INSTALL_TESTS: o.install === false ? '' : '1',
      },
    })
    return { status: r.status, last: r.stdout.trim().split('\n').slice(-3) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

it('ends with a plain pass when everything ran', () => {
  const r = verify()
  assert.equal(r.status, 0)
  assert.equal(r.last.at(-1), '✓ verify passed')
})

it('ends by naming what was not run, once, with the same exit code', () => {
  const r = verify({ note: 'the moving brain: no graphics card here' })
  assert.equal(r.status, 0)
  assert.match(r.last.at(-2) as string, /NOT complete/)
  assert.equal(r.last.at(-1), '  ✗ NOT RUN: the moving brain: no graphics card here')
  assert.ok(!r.last.includes('✓ verify passed'))
})

it('says so too when the database does not answer', () => {
  const r = verify({ database: false })
  assert.equal(r.status, 0)
  assert.match(r.last.at(-1) as string, /NOT RUN: the end-to-end tests/)
})

it('says so too when the installation in containers was not asked for', () => {
  const r = verify({ install: false })
  assert.equal(r.status, 0)
  assert.match(r.last.at(-1) as string, /NOT RUN: the installation in real containers/)
})
