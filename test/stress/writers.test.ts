// Everything that writes, at once (review of v0.10.0, second round): two reviews in a row found writers that locked the
// same things in different orders, or that asked for a second connection while they held a lock. This runs every kind of
// writer together over real HTTP, on one wiki, with the ten connections of an installation, refusals in the mix, the
// purges and the sweeps of the server; and it fails if anything hangs, answers 500, or answers «busy» (which is what two
// that waited for each other get). What each one is told otherwise (done, refused, a conflict) is its own tests' matter:
// here every kind must be done at least once, so it is known to have run.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { embedPending } from '../../src/domain/meaning.ts'
import { closeIdle } from '../../src/domain/sessions.ts'
import { foldTrail } from '../../src/domain/trail.ts'
import { fakeProvider } from '../helpers/meaning.ts'
import { skipPg } from '../helpers/pg.ts'
import { type Call, type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
const ROUNDS = 10
// One round takes well under a second; past this, it hangs.
const HANGS_MS = 30_000
// The same order every run; another seed tries another.
const SEED = Number(process.env.RSC_BRAIN_STRESS_SEED ?? 1)
const random = (() => {
  let a = SEED
  return () => {
    a = (a * 1_103_515_245 + 12_345) % 2_147_483_648
    return a / 2_147_483_648
  }
})()
const shuffled = <T>(xs: T[]): T[] =>
  xs
    .map((x) => [random(), x] as const)
    .sort((x, y) => x[0] - y[0])
    .map((x) => x[1])

describe('every kind of writer at once', { skip: skipPg, timeout: 240_000 }, () => {
  let w: World
  const meaning = { test: fakeProvider() }
  const who: Record<string, { id: string; key: string }> = {}
  const key = (n: string) => who[n]?.key as string
  let coraWeb: string
  let coleWeb: string
  let bossWeb: string
  let n = 0
  const fresh = (kind: string) => {
    n += 1
    return `${kind}/${n}`
  }

  const post = (k: string, path: string, body: Json = {}) => w.call(k, 'POST', path, body)
  const web = (s: string, method: string, path: string, body?: Json) => w.callWeb(s, method, path, body)
  const good = (r: Call) => {
    assert.ok(r.status < 300, `${r.status} ${r.text}`)
    return r.body
  }
  const create = (address: string, body = 'Text.') => ({
    op: 'create',
    address,
    type: 'topic',
    title: `Page ${address}`,
    summary: 'S.',
    body,
    sources: [{ url: 'https://example.com/a' }],
    reason: 'R.',
  })
  const edit = (address: string, baseRevision: number, body: string) => ({
    op: 'edit',
    address,
    baseRevision,
    body,
    reason: 'R.',
  })
  const proposed = async (address: string, title = 'P', body?: string) => {
    const b = good(
      await post(key('cole'), '/v1/brains/ar/proposals', { title, ops: [create(address, body)] }),
    )
    return { change: String(b.undo), proposal: String((b.proposal as Json).id) }
  }
  const held = async (o: Json = {}) => {
    const a = fresh('held')
    good(await web(coraWeb, 'POST', '/v1/brains/ar/wiki/changes', { ...create(a), sources: [] }))
    good(await web(coraWeb, 'PUT', `/v1/brains/ar/protection/${a}`, { protected: true }))
    const b = good(
      await post(key('cole'), '/v1/brains/ar/proposals', {
        title: 'Held',
        ops: [{ ...edit(a, 1, 'By Cole.'), ...o }],
      }),
    )
    return String((b.proposal as Json).id)
  }
  const entry = async (o: Json = {}) =>
    String(
      (
        good(
          await post(key('cole'), '/v1/brains/ar/entries', {
            type: 'learning',
            title: fresh('Entry'),
            content: 'Something learnt.',
            ...o,
          }),
        ).receipt as Json
      ).entryId,
    )
  const session = async () =>
    String((good(await post(key('hermes'), '/v1/brains/ar/sessions', { purpose: 'S' })).session as Json).id)

  // What is decided on what was read is read again when a purge came between, as an agent or a person does.
  const readAndSend = async (read: () => Promise<Call>, send: (fingerprint: unknown) => Promise<Call>) => {
    let seen = good(await read()).fingerprint
    return async () => {
      for (let i = 0; ; i++) {
        const r = await send(seen)
        if (r.status !== 409 || i === 10) return r
        const again = await read()
        if (again.status !== 200) return again
        seen = again.body.fingerprint
      }
    }
  }
  // An undo that waited behind a purge is refused; whoever sent it looks and sends it again.
  const undo = (send: () => Promise<Call>) => async () => {
    for (let i = 0; ; i++) {
      const r = await send()
      if (r.status !== 409 || i === 10) return r
    }
  }
  // The first is the kind's; the others go with it, on the same rows, and only must not break.
  const together =
    (first: () => Promise<Call>, ...others: Array<() => Promise<Call>>) =>
    async () => {
      const [r, ...rest] = await Promise.all([first(), ...others.map((f) => f())])
      return rest.find((x) => x.status >= 500) ?? (r as Call)
    }
  // Each kind prepares what it needs and gives the call to make with the others. `refused`: it is meant to be.
  type Job = () => Promise<Call>
  type Kind = { make: () => Promise<Job>; refused?: true }
  const kinds: Record<string, Kind> = {
    propose: {
      make: async () => () =>
        post(key('cole'), '/v1/brains/ar/proposals', { title: 'P', ops: [create(fresh('p'))] }),
    },
    'propose, a reader': {
      refused: true,
      make: async () => () =>
        post(key('rita'), '/v1/brains/ar/proposals', { title: 'P', ops: [create(fresh('p'))] }),
    },
    write: {
      make: async () => () =>
        post(key('hermes'), '/v1/brains/ar/wiki/write', { title: 'W', ops: [create(fresh('w'))] }),
    },
    'write, without the permission': {
      refused: true,
      make: async () => () =>
        post(key('cole'), '/v1/brains/ar/wiki/write', { title: 'W', ops: [create(fresh('w'))] }),
    },
    'write by hand': {
      make: async () => () =>
        web(coraWeb, 'POST', '/v1/brains/ar/wiki/changes', { ...create(fresh('h')), sources: [] }),
    },
    'keep with a key': {
      make: async () => {
        const { change } = await proposed(fresh('k'))
        return readAndSend(
          () => w.call(key('hermes'), 'GET', `/v1/wiki/changes/${change}`),
          (fingerprint) =>
            post(key('hermes'), `/v1/wiki/changes/${change}/keep`, { fingerprint, reason: 'Right.' }),
        )
      },
    },
    'keep in the web': {
      make: async () => {
        const { change } = await proposed(fresh('k'))
        return () => web(coraWeb, 'POST', `/v1/wiki/changes/${change}/keep`, {})
      },
    },
    'keep, a contributor in the web': {
      refused: true,
      make: async () => {
        const { change } = await proposed(fresh('k'))
        return () => web(coleWeb, 'POST', `/v1/wiki/changes/${change}/keep`, {})
      },
    },
    'undo with a key': {
      make: async () => {
        const { change } = await proposed(fresh('u'))
        return undo(() => post(key('hermes'), `/v1/wiki/changes/${change}/undo`, { comment: 'Wrong.' }))
      },
    },
    'undo in the web': {
      make: async () => {
        const { change } = await proposed(fresh('u'))
        return undo(() => web(coraWeb, 'POST', `/v1/wiki/changes/${change}/undo`, { comment: 'Wrong.' }))
      },
    },
    approve: {
      make: async () => {
        const id = await held()
        return readAndSend(
          () => w.call(key('hermes'), 'GET', `/v1/proposals/${id}/review`),
          (fingerprint) => post(key('hermes'), `/v1/proposals/${id}/approve`, { fingerprint }),
        )
      },
    },
    return: {
      make: async () => {
        const id = await held()
        return readAndSend(
          () => web(coraWeb, 'GET', `/v1/proposals/${id}/review`),
          (fingerprint) =>
            web(coraWeb, 'POST', `/v1/proposals/${id}/return`, { fingerprint, comment: 'Not here.' }),
        )
      },
    },
    withdraw: {
      make: async () => {
        const id = await held()
        return () => post(key('cole'), `/v1/proposals/${id}/withdraw`)
      },
    },
    protect: {
      make: async () => {
        const a = fresh('protected')
        await proposed(a)
        return () => web(coraWeb, 'PUT', `/v1/brains/ar/protection/${a}`, { protected: true })
      },
    },
    'protect, a contributor': {
      refused: true,
      make: async () => {
        const a = fresh('protected')
        await proposed(a)
        return () => web(coleWeb, 'PUT', `/v1/brains/ar/protection/${a}`, { protected: true })
      },
    },
    settings: {
      make: async () => () =>
        web(coraWeb, 'PUT', '/v1/brains/ar/wiki/settings', { usageNote: `Note ${random()}` }),
    },
    'debate, a contributor': {
      refused: true,
      make: async () => () =>
        web(coleWeb, 'PUT', '/v1/brains/ar/wiki/debates', { a: 'x', b: 'y', known: true }),
    },
    'purge a page': {
      make: async () => {
        const a = fresh('purged')
        const word = `Word${n}`
        await proposed(a, `About ${word}`, `It names ${word}.`)
        return () =>
          web(bossWeb, 'POST', '/v1/brains/ar/wiki/purge', {
            address: a,
            revision: 1,
            text: [word],
            reason: 'Personal data.',
          })
      },
    },
    'purge a proposal': {
      make: async () => {
        // With the correction its undo left, which somebody forgets at the same time.
        const p = await proposed(fresh('purged'))
        const u = good(await post(key('hermes'), `/v1/wiki/changes/${p.change}/undo`, { comment: 'Wrong.' }))
        return together(
          () => web(bossWeb, 'POST', `/v1/proposals/${p.proposal}/purge`, { reason: 'Personal data.' }),
          () => web(coraWeb, 'POST', `/v1/entries/${u.correction}/forget`, { reason: 'Old.' }),
        )
      },
    },
    'purge an entry': {
      make: async () => {
        // With a proposal that waits and cites it, which its author withdraws at the same time.
        const id = await entry()
        const p = await held({ sources: [{ entryId: id }] })
        return together(
          () => web(bossWeb, 'POST', `/v1/entries/${id}/purge`, { reason: 'Personal data.' }),
          () => post(key('cole'), `/v1/proposals/${p}/withdraw`),
        )
      },
    },
    'save an entry': {
      make: async () => () =>
        post(key('cole'), '/v1/brains/ar/entries', {
          type: 'learning',
          title: fresh('Entry'),
          content: 'Learnt.',
        }),
    },
    'save an entry, a reader': {
      refused: true,
      make: async () => () =>
        post(key('rita'), '/v1/brains/ar/entries', { type: 'learning', title: 'E', content: 'C.' }),
    },
    'edit an entry': {
      make: async () => {
        const id = await entry()
        return () =>
          w.call(key('cole'), 'PATCH', `/v1/entries/${id}`, { baseRevision: 1, content: 'Better.' })
      },
    },
    'forget an entry': {
      make: async () => {
        const id = await entry()
        return () => post(key('cole'), `/v1/entries/${id}/forget`, { reason: 'Old.' })
      },
    },
    'pin an entry': {
      make: async () => {
        const id = await entry()
        return () => web(coraWeb, 'POST', `/v1/entries/${id}/pin`)
      },
    },
    'pin an entry, a contributor': {
      refused: true,
      make: async () => {
        const id = await entry()
        return () => post(key('cole'), `/v1/entries/${id}/pin`)
      },
    },
    relate: {
      make: async () => {
        const [from, to] = [await entry(), await entry()]
        return () => post(key('cole'), '/v1/brains/ar/relations', { from, to, kind: 'not_related' })
      },
    },
    'open a session': {
      make: async () => () => post(key('hermes'), '/v1/brains/ar/sessions', { purpose: 'S' }),
    },
    'end a session': {
      make: async () => {
        const id = await session()
        return () => post(key('hermes'), `/v1/sessions/${id}/end`)
      },
    },
    'sum up a session': {
      make: async () => {
        const id = await session()
        return () => post(key('hermes'), `/v1/sessions/${id}/summary`, { content: 'Done.' })
      },
    },
    'change a member': {
      make: async () => () =>
        web(coraWeb, 'PUT', `/v1/brains/ar/members/${who.rita?.id}`, { role: 'reader' }),
    },
    'read a page': {
      make: async () => {
        const a = fresh('read')
        await proposed(a)
        return () => w.call(key('rita'), 'GET', `/v1/brains/ar/pages/${a}`)
      },
    },
    search: { make: async () => () => w.call(key('rita'), 'GET', '/v1/search?q=text') },
    'delete a brain': {
      make: async () => {
        // With a change in it that somebody keeps, one they undo, and a session they end, at the same time.
        const slug = `gone-${fresh('x').slice(2)}`
        good(await post(key('cora'), '/v1/brains', { slug, purpose: 'Goes.' }))
        await w.member(slug, who.cole?.id as string, 'contributor')
        const ids: string[] = []
        for (const a of ['one', 'two'])
          ids.push(
            String(
              good(await post(key('cole'), `/v1/brains/${slug}/proposals`, { title: 'P', ops: [create(a)] }))
                .undo,
            ),
          )
        const s = String(
          (good(await post(key('cole'), `/v1/brains/${slug}/sessions`, { purpose: 'S' })).session as Json).id,
        )
        return together(
          () => web(bossWeb, 'DELETE', `/v1/brains/${slug}`, { confirm: slug }),
          () => web(coraWeb, 'POST', `/v1/wiki/changes/${ids[0]}/keep`, {}),
          () => web(coraWeb, 'POST', `/v1/wiki/changes/${ids[1]}/undo`, { comment: 'Wrong.' }),
          () => post(key('cole'), `/v1/sessions/${s}/end`),
        )
      },
    },
  }

  before(async () => {
    w = await world({ pool: 10, meaning })
    who.cora = await w.person('Cora')
    who.cole = await w.person('Cole')
    who.rita = await w.person('Rita')
    who.boss = await w.person('Bruna', { isAdmin: true })
    who.hermes = await w.service('Hermes')
    good(await post(key('cora'), '/v1/brains', { slug: 'ar', purpose: 'Everything at once.' }))
    await w.member('ar', who.cole.id, 'contributor')
    await w.member('ar', who.hermes.id, 'contributor')
    await w.member('ar', who.rita.id, 'reader')
    coraWeb = await w.web(who.cora.id)
    coleWeb = await w.web(who.cole.id)
    bossWeb = await w.web(who.boss.id)
    const k = await w.db.one("SELECT id FROM credentials WHERE account_id = $1 AND kind = 'main'", [
      who.hermes.id,
    ])
    good(await web(coraWeb, 'PUT', `/v1/brains/ar/wiki/writers/${k?.id}`))
    good(await web(bossWeb, 'PUT', '/v1/admin/meaning', { provider: 'test', accept: true }))
  })
  after(async () => w.close())

  it('nothing hangs and nothing breaks', async () => {
    const done = new Map<string, number>()
    const wrong: string[] = []
    let swept = 0
    for (let round = 0; round < ROUNDS; round++) {
      const jobs: Array<[string, Job]> = []
      for (const [name, kind] of Object.entries(kinds)) jobs.push([name, await kind.make()])
      // Refusals come many at once too, more than the pool has connections.
      for (let i = 0; i < 12; i++)
        jobs.push(['propose, a reader', await (kinds['propose, a reader'] as Kind).make()])
      // The trail is old enough to fold, and a session idle enough to close.
      await w.db.query("UPDATE trail SET at = now() - interval '1 year'")
      const sweeps = async () => {
        await foldTrail(w.db, new Date())
        await closeIdle(w.db, w.clock())
        swept += await embedPending(w.db, meaning, w.clock())
      }
      let timer: NodeJS.Timeout | undefined
      const open = new Set<string>()
      const late = new Promise<never>((_, no) => {
        timer = setTimeout(() => {
          no(
            new Error(
              `seed ${SEED}, round ${round}: still waiting after ${HANGS_MS} ms: ${[...open].join('; ')}`,
            ),
          )
        }, HANGS_MS)
      })
      try {
        await Promise.race([
          Promise.all([
            sweeps(),
            ...shuffled(jobs).map(async ([name, job], i) => {
              const id = `${name} #${i}`
              open.add(id)
              const r = await job()
              open.delete(id)
              if (r.status >= 500) wrong.push(`seed ${SEED}, round ${round}, ${name}: ${r.status} ${r.text}`)
              const refused = kinds[name]?.refused === true
              // Done, refused when it must be, or a conflict with another of them; nothing else.
              if (refused ? r.status !== 403 : ![200, 201, 204, 409].includes(r.status) && r.status < 500)
                wrong.push(`${name}: ${r.status} ${r.text}`)
              if (refused || r.status < 300) done.set(name, (done.get(name) ?? 0) + 1)
            }),
          ]),
          late,
        ])
      } finally {
        clearTimeout(timer)
      }
      w.advance(1000)
    }
    assert.deepEqual(wrong, [])
    assert.deepEqual(
      Object.keys(kinds).filter((k) => !done.get(k)),
      [],
      'each kind was done at least once',
    )
    assert.ok(swept > 0, 'vectors were stored meanwhile')
  })
})
