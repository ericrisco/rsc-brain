// Whoever opens no Sleep is answered what v0.23.0 answered (spec rsc-brain-sleep, S14): what is given to compile, the health
// of the wiki and the use of the memory, of a brain with some of everything. What v0.23.0 said is kept in
// test/fixtures/v0.23.0-answers.json, made with its own code. What changed since on purpose is written here, in ADDED: that
// file is never made again with the code of today.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, describe, it } from 'node:test'
import { candidateTodo } from '../../src/domain/wiki/health-todo.ts'
import { type Asked, brainOf0230, inOrder } from '../fixtures/v0.23.0-answers.brain.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
type Answers = Record<string, Json>

// By answer, what it said and what it says now. All the rest is to be the same, to the last field.
// v0.24.0: Memory use tells the last Sleep, so no version is said any more to bring it; there was none here.
const NO_SLEEP = (was: Json): Json => ({ ...was, availableFrom: {} })
type Added = Record<string, (was: Json, all: Answers) => Json>
const ALWAYS: Added = {
  'curator GET memory/health': NO_SLEEP,
  'curator GET memory/health?weeks=4': NO_SLEEP,
  'curator GET memory/health?weeks=52': NO_SLEEP,
}
const ADDED: Added = {
  ...ALWAYS,
  // v0.24.0: the small care, with Sleep on, has two candidates among its three things, with what to do about them.
  'agent GET wiki/health?small=1': (was, all) => {
    const memory = all['curator GET memory/health'] as {
      candidates: { items: { id: string; title: string }[] }
    }
    const [repair] = was.todo as Json[]
    return {
      ...was,
      candidates: memory.candidates.items.slice(0, 2).map(({ id, title }) => ({ id, title })),
      broken: (was.broken as Json[]).slice(0, 1),
      counts: { ...(was.counts as Json), broken: 1 },
      todo: [...candidateTodo(2), { ...repair, count: 1 }],
    }
  },
}

describe('whoever opens no Sleep is answered as in v0.23.0 (S14)', { skip: skipPg }, () => {
  let w: World
  let asked: Asked
  let was: Answers
  before(async () => {
    was = JSON.parse(await readFile(new URL('../fixtures/v0.23.0-answers.json', import.meta.url), 'utf8'))
    w = await world()
    asked = await brainOf0230(w)
  })
  after(async () => w?.close())

  const same = async (expected: Answers) => {
    const now = inOrder(await asked.answers())
    assert.deepEqual(Object.keys(now), Object.keys(was))
    for (const [k, v] of Object.entries(now)) assert.deepEqual(v, expected[k], k)
  }

  const but = (added: Added) =>
    Object.fromEntries(Object.entries(was).map(([k, v]) => [k, added[k]?.(v, was) ?? v]))

  it('the same of everything, but for what was added on purpose', async () => {
    await same(but(ADDED))
  })

  it('with Sleep off, the same of everything, but for what says when Sleep arrives', async () => {
    await w.db.query(
      `INSERT INTO wiki_settings (brain_id, sleep_enabled) SELECT id, false FROM brains WHERE slug = $1
       ON CONFLICT (brain_id) DO UPDATE SET sleep_enabled = false`,
      [asked.slug],
    )
    await same(but(ALWAYS))
  })
})
