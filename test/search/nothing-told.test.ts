// What the figures of a search and of the start context must not tell, and what a long task must not leave behind (from the
// second security review of 0.14.0). Only a curator who asks sees a forgotten entry; nobody else may learn a word of it.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { embedRound } from '../../src/domain/meaning.ts'
import { TASK_CHARS } from '../../src/domain/startup.ts'
import { fakeProvider } from '../helpers/meaning.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Item = { id: string; title: string; factors: { relevance: number } }
type Found = { items: Item[]; taskCut?: true; text?: string }

describe('what an answer must not tell', { skip: skipPg }, () => {
  const test = fakeProvider('test', 'fake-1')
  let w: World
  let cora: { id: string; key: string }
  let rita: { id: string; key: string }

  const get = async (key: string, path: string) => {
    const r = await w.call(key, 'GET', path)
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as Found
  }
  const save = async (title: string, content: string) => {
    const r = await w.call(cora.key, 'POST', '/v1/brains/zoo/entries', { type: 'fact', title, content })
    assert.equal(r.status, 201, r.text)
    return (r.body.receipt as { entryId: string }).entryId
  }

  before(async () => {
    w = await world({ meaning: { test } })
    cora = await w.person('Cora', { isAdmin: true })
    rita = await w.person('Rita')
    await w.call(cora.key, 'POST', '/v1/brains', { slug: 'zoo', purpose: 'Z.' })
    await w.call(cora.key, 'POST', '/v1/brains/zoo/sessions', { purpose: 'x' })
    await save('Zebra rule', 'The zebra eats at nine, in the warehouse.')
    for (const x of ['lions', 'tigers', 'otters']) await save(`About ${x}`, `The ${x} eat at ten.`)
    const gone = await save('Marta', 'Marta gets fired in June; the alarm code is 4821 for the warehouse.')
    const r = await w.call(cora.key, 'POST', `/v1/entries/${gone}/forget`, { reason: 'wrong' })
    assert.equal(r.status, 200, r.text)
    await w.member('zoo', rita.id, 'reader')
  })
  after(async () => {
    await w.close()
  })

  it('a word only a forgotten entry has is as a word nobody has, in a search and in the context', async () => {
    const figures = async (q: string) => {
      const asked = encodeURIComponent(q)
      const search = await get(rita.key, `/v1/search?brains=zoo&q=${asked}`)
      const forgotten = await get(rita.key, `/v1/search?brains=zoo&include=forgotten&q=${asked}`)
      const context = await get(rita.key, `/v1/brains/zoo/context?task=${asked}`)
      return [search, forgotten, context].map((f) => f.items.map((i) => [i.title, i.factors.relevance]))
    }
    const nobody = await figures('zebra promoted')
    assert.deepEqual(
      nobody.map((x) => x.map(([title]) => title)),
      [['Zebra rule'], ['Zebra rule'], ['Zebra rule']],
    )
    for (const word of ['marta', 'fired', 'june', '4821'])
      assert.deepEqual(await figures(`zebra ${word}`), nobody, word)
    // Nor how many have a word that others have too: «warehouse» is in one that is not forgotten, as «nine» is.
    assert.deepEqual(await figures('zebra warehouse'), await figures('zebra nine'))
  })

  it('a curator who asks for the forgotten still finds it by its words', async () => {
    const found = await get(cora.key, '/v1/search?brains=zoo&include=forgotten&q=4821')
    assert.deepEqual(
      found.items.map((i) => i.title),
      ['Marta'],
    )
    assert.deepEqual((await get(cora.key, '/v1/search?brains=zoo&q=4821')).items, [])
  })

  it('of a long task only what is used is kept', async () => {
    const task = `zebra ${'word '.repeat(2000)}`
    const c = await get(rita.key, `/v1/brains/zoo/context?task=${encodeURIComponent(task)}`)
    assert.equal(c.taskCut, true)
    const row = await w.db.one<{ query: string }>(
      "SELECT query FROM trail WHERE kind = 'context' ORDER BY id DESC LIMIT 1",
    )
    assert.equal(row?.query, task.slice(0, TASK_CHARS))
  })

  it('a secret that crosses the cut of a long task does not go to the provider, nor half of it', async () => {
    const on = await w.callWeb(await w.web(cora.id), 'PUT', '/v1/admin/meaning', {
      provider: 'test',
      accept: true,
    })
    assert.equal(on.status, 200, on.text)
    while ((await embedRound(w.db, { test }, w.clock)) > 0) {}
    const token = `ghp_${'a1b2c3d4e5f6'.repeat(3)}`
    for (const part of [1, 20, 39]) {
      test.sent.length = 0
      const before = 'zebra '.padEnd(TASK_CHARS - part, 'of ')
      await get(
        rita.key,
        `/v1/brains/zoo/context?task=${encodeURIComponent(`${before.slice(0, -1)} ${token} end`)}`,
      )
      assert.ok(test.sent.length > 0)
      assert.ok(!/ghp|a1b2/.test(test.sent.join(' ')), test.sent.join(' ').slice(-80))
    }
  })

  it('when all the words of a task are only in what was replaced, what is hardly close does not go in', async () => {
    const figures: unknown[] = []
    for (const slug of ['never', 'gone']) {
      await w.call(cora.key, 'POST', '/v1/brains', { slug, purpose: 'M.' })
      const save = async (title: string, content: string) => {
        const r = await w.call(cora.key, 'POST', `/v1/brains/${slug}/entries`, {
          type: 'decision',
          title,
          content,
        })
        assert.equal(r.status, 201, r.text)
        return (r.body.receipt as { entryId: string }).entryId
      }
      // The audience once and the logo three times: just close enough to be found by meaning.
      const note = await save('Note', 'publico logo brand logo')
      if (slug === 'gone') {
        const old = await save('Audience', 'About the audience.')
        await w.db.query('UPDATE entries SET superseded_by = $1 WHERE id = $2', [note, old])
      }
      while ((await embedRound(w.db, { test }, w.clock)) > 0) {}
      const found = await get(cora.key, `/v1/search?brains=${slug}&q=audience`)
      assert.deepEqual(
        found.items.map((i) => i.title),
        ['Note'],
        slug,
      )
      figures.push((await get(cora.key, `/v1/brains/${slug}/context?task=audience`)).items)
    }
    assert.deepEqual(figures, [[], []])
  })
})
