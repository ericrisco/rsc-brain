// What a purge takes away stays away, whatever a Sleep kept of it (spec rsc-brain-sleep, «Deshacer»; round 2, E1): a rare
// word is put wherever a Sleep can write one, it is purged, the Sleep is undone, in every order, and no table has it.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { Params } from '../../src/db/db.ts'
import { pastAddresses } from '../../src/domain/wiki/purge-past.ts'
import { backup } from '../../src/ops/backup/backup.ts'
import { restore } from '../../src/ops/backup/restore.ts'
import { treeFromZip } from '../../src/ops/import/tree.ts'
import { anywhere } from '../helpers/anywhere.ts'
import { download } from '../helpers/download.ts'
import { freshDatabase, skipPg } from '../helpers/pg.ts'
import { TEST_SECRET, type World } from '../helpers/world.ts'
import { type B, type Json, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, open, done, ok, refused, propose, write, edit, create, entry, relate, byHand } = kit
const { undoSleep, undoChange, pages, cole, cora, rita } = kit

describe('a purge and what a Sleep kept', { skip: skipPg }, () => {
  let w: World
  let boss: string
  let n = 0
  before(async () => {
    w = await kit.start()
    boss = await w.web((await w.person('Ada', { isAdmin: true })).id)
  })
  after(async () => w?.close())

  // A word nobody has said yet, that an address can have too.
  const rare = () =>
    `zorbelina${(n++).toString(26).replace(/\d/g, (d) => 'qrstuvwxyz'[Number(d)] as string)}x`
  const nowhere = async (word: string, what = '') => assert.deepEqual(await anywhere(w.db, word), [], what)
  const tryPurge = (b: B, address: string, word: string | string[], revisions = [1]) =>
    w.callWeb(boss, 'POST', `/v1/brains/${b.slug}/wiki/purge`, {
      address,
      revisions,
      text: [word].flat(),
      reason: 'A private name.',
    })
  const purge = async (b: B, address: string, word: string, revisions = [1]) =>
    ok(await tryPurge(b, address, word, revisions))
  const purgeEntry = async (id: string) =>
    ok(await w.callWeb(boss, 'POST', `/v1/entries/${id}/purge`, { reason: 'Private.' }))
  const undone = async (id: string, o: Json = {}) => {
    const out = ok(await undoSleep(id, o))
    assert.deepEqual(out.notUndone, [])
    return out
  }
  const page = async (b: B, address: string) =>
    ok(await w.call(rita.key, 'GET', `/v1/brains/${b.slug}/pages/${address}`)).page as { body: string }
  const change = async (b: B, ops: Json[], o: Json = {}) =>
    String(ok(await propose(b, cole.key, ops, o)).undo)

  it('E1: a mention that a Sleep took off and a purge erased does not come back with the undo', async () => {
    for (const order of ['purge, undo', 'undo, purge', 'purge, undo, purge']) {
      const word = rare()
      const b = await brain()
      await byHand(b, create('q', { body: `See [[people/${word}]] for it, and [[people/ana]].` }))
      await byHand(b, create('p', { body: `It was ${word}.` }))
      const { sleep } = await open(b, cole.key)
      await change(b, [edit('q', 1, 'See nobody.')])
      await done(sleep.id, cole.key)
      if (order.startsWith('purge')) await purge(b, 'p', word)
      if (order === 'undo, purge') {
        await undone(sleep.id, { comment: `As ${word} said.` })
        // Now it is a link of a page: as any address, it is taken off by hand first.
        refused(await tryPurge(b, 'p', word), 409, 'text_in_address')
        await byHand(b, edit('q', 3, 'See nobody.'))
        await purge(b, 'p', word)
      } else {
        await undone(sleep.id, { comment: 'As it was.' })
        assert.equal((await page(b, 'q')).body, 'See [[people/[purged]]] for it, and [[people/ana]].')
        const links = await w.db.query(
          "SELECT to_address AS a FROM page_links WHERE brain_id = $1 AND kind = 'mentions'",
          [b.id],
        )
        assert.deepEqual(links, [{ a: 'people/ana' }])
        const health = await w.call(rita.key, 'GET', `/v1/brains/${b.slug}/wiki/health`)
        ok(health)
        assert.ok(!health.text.includes(word), health.text)
        const told = await w.db.query(
          "SELECT to_address AS a FROM wiki_health_undone WHERE brain_id = $1 AND kind = 'broken'",
          [b.id],
        )
        assert.deepEqual(told, [{ a: 'people/ana' }])
      }
      const left = (await anywhere(w.db, word)).filter((x) => !x.startsWith('entr'))
      assert.deepEqual(left, [], order)
      // The comment is an entry of the journal too, which is purged as one.
      for (const e of await w.db.query("SELECT id FROM entries WHERE brain_id = $1 AND type = 'correction'", [
        b.id,
      ]))
        await purgeEntry(String(e.id))
      await nowhere(word, order)
    }
  })

  // A Sleep that writes the word in every place it can, over a wiki where it was already. Answers its changes, in their order.
  const everywhere = async (word: string) => {
    const Word = `${word[0]?.toUpperCase()}${word.slice(1)}`
    const b = await brain()
    await kit.letWrite(b, cole.key)
    await byHand(b, create('p', { body: `It was ${Word}.` }))
    await byHand(b, create('q', { body: `See [[people/${word}]], [[people/${word}|her]] and [[p]].` }))
    await byHand(b, create('r', { body: `Ask [[r]] and [[nowhere/${word}]].` }))
    await byHand(b, create('s', { links: [{ kind: 'related', to: 'p' }] }))
    ok(
      await w.call(cole.key, 'POST', `/v1/brains/${b.slug}/wiki/health/ok`, {
        kind: 'broken',
        items: [{ address: 'r', other: `nowhere/${word}` }],
        ok: true,
        reason: `${Word} will write it.`,
      }),
    )
    // The page whose text is asked to go: the Sleep has nothing to do with it.
    await byHand(b, create('z', { body: `${Word} lives here.` }))
    const { sleep } = await open(b, cole.key)
    const made: string[] = []
    const does = async (ops: Json[], o: Json = {}) => made.push(await change(b, ops, o))
    const writes = async (ops: Json[], o: Json = {}) =>
      made.push(String(ok(await write(b, cole.key, ops, o)).undo))
    const said = { title: `About ${Word}`, reason: `As ${Word} asked.` }
    const why = `Because of ${Word}.`
    await does([{ ...edit('q', 1, `See ${Word}, [[later/${word}]] and [[p]].`), reason: why }], {
      ...said,
      requestKey: `${word}1`,
    })
    await does([
      {
        ...edit('p', 1, `Now ${Word}.`),
        title: `${Word} at work`,
        summary: `Of ${Word}.`,
        tags: [word],
        sources: [{ url: `https://example.com/${word}`, title: Word }],
      },
    ])
    await does([{ ...edit('r', 1, 'Ask nobody.'), reason: why }])
    // Pages at an address with it, which are no more, or are elsewhere again.
    await writes([create(`people/${word}`, { body: 'Hers.' })], { requestKey: `${word}2` })
    await writes([{ op: 'move', address: 's', to: `now/${word}`, reason: why }])
    await writes([edit(`now/${word}`, 2, `Of [[now/${word}]].`)])
    for (const id of [made[5], made[4], made[3]])
      ok(await undoChange(id, cole.key, { requestKey: `u${id}`, overwrite: [`now/${word}`] }))
    await does([edit('q', 2, 'See nobody.')])
    const session = sleep.session
    const [one, two] = [
      await entry(b, cole.key, `Of ${Word}`, {
        content: `She is ${Word}, ${word}.`,
        tags: [word],
        refs: [word],
      }),
      await entry(b, cole.key, 'Another'),
    ]
    ok(await relate(b, cole.key, two, one, { reason: `Both of ${Word}.` }))
    ok(await w.call(cole.key, 'GET', `/v1/search?brains=${b.slug}&q=${word}`))
    const closed = await done(sleep.id, cole.key, {
      summary: `Went through what ${Word} said.`,
      left: `Ask ${Word}.`,
      requestKey: `${word}3`,
    })
    assert.ok(session)
    const summary = String((closed.receipt as Json).entryId)
    return { b, sleep, made, one, summary }
  }

  it('a word that a Sleep wrote wherever it can is nowhere once purged, whenever the Sleep is undone', async () => {
    type All = Awaited<ReturnType<typeof everywhere>>
    const wiki = ({ b }: All, word: string) => purge(b, 'z', word)
    const steps: Record<string, (x: All, word: string) => Promise<unknown>> = {
      purge: wiki,
      undo: ({ sleep }) => undone(sleep.id, { requestKey: `s${sleep.id}` }),
      // One change alone: of another page, the last of `q`, and the one before that.
      other: ({ made }) => undoOne(made[1]),
      last: ({ made }) => undoOne(made[6]),
      first: ({ made }) => undoOne(made[0]),
      proposals: async ({ b }) => {
        for (const p of await w.db.query('SELECT id FROM proposals WHERE brain_id = $1', [b.id]))
          ok(await w.callWeb(boss, 'POST', `/v1/proposals/${p.id}/purge`, { reason: 'Private.' }))
      },
      entries: async ({ one, summary }) => {
        await purgeEntry(one)
        await purgeEntry(summary)
      },
    }
    const undoOne = async (id: unknown) =>
      ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${id}/undo`, { overwrite: ['q'] }))
    for (const order of [
      'entries purge undo',
      'purge entries undo',
      'proposals purge entries undo',
      'purge proposals undo entries',
      'purge last undo entries',
      'other purge undo entries',
      'other purge last undo entries',
      'purge last first undo entries',
    ]) {
      const word = rare()
      const x = await everywhere(word)
      const at = await anywhere(w.db, word)
      // The word is where it is thought to be, or this proves nothing.
      for (const c of [
        'wiki_change_parts.links_out_before',
        'wiki_change_parts.links_out_after',
        'wiki_change_parts.addresses_added',
        'wiki_change_parts.address_after',
        'wiki_health_ok.to_address',
        'wiki_health_ok.reason',
        'wiki_log.pages',
        'pages.address',
        'page_revisions.address',
        'request_keys.receipt',
        'sleeps.left_note',
        'relations.reason',
        'entry_revisions.content',
        'proposal_ops.op',
        'trail.query',
      ])
        assert.ok(at.includes(c), `${c} in ${at}`)
      for (const step of order.split(' ')) await steps[step]?.(x, word)
      await nowhere(word, order)
      assert.equal((await page(x.b, 'q')).body, 'See [[people/[purged]]], [[people/[purged]|her]] and [[p]].')
      const links = await w.db.query(
        `SELECT p.address AS a, l.to_address AS b FROM page_links l JOIN pages p ON p.id = l.from_page
          WHERE l.brain_id = $1 AND kind = 'mentions' ORDER BY 1, 2`,
        [x.b.id],
      )
      assert.deepEqual(links, [{ a: 'q', b: 'p' }], order)
      for (const path of ['wiki/health', 'wiki/log', 'pages', 'activity']) {
        const r = await w.callWeb(cora.web, 'GET', `/v1/brains/${x.b.slug}/${path}`)
        assert.ok(!r.text.includes(word), `${order}: ${path}`)
      }
      // The change that made a page at an address with it can be brought back, at another.
      const [back] = await w.db.query(
        `SELECT c.id, p.id AS page FROM wiki_changes c JOIN wiki_log l ON l.id = c.log_id AND l.kind = 'undo'
           JOIN wiki_change_parts x ON x.change_id = c.id JOIN pages p ON p.id = x.page_id
          WHERE c.brain_id = $1 AND p.status = 'retired'`,
        [x.b.id],
      )
      await undoOne(back?.id)
      const again = await w.db.one(
        'SELECT p.address, a.page_id FROM pages p JOIN page_addresses a USING (address) WHERE p.id = $1',
        [back?.page],
      )
      assert.match(String(again?.address), /^purged\/[0-9a-f]{16}$/)
      assert.equal(again?.page_id, back?.page)
      await nowhere(word, `${order}, and back`)
    }
  })

  it('nor is it in a copy or an export made after', async () => {
    const word = rare()
    const { b, sleep, one, summary } = await everywhere(word)
    await purge(b, 'z', word)
    await purgeEntry(one)
    await purgeEntry(summary)
    await undone(sleep.id)
    const dir = await mkdtemp(join(tmpdir(), 'brain-purged-'))
    const target = await freshDatabase()
    try {
      const made = await backup.create(w.db, { dir, secret: TEST_SECRET, reason: 'manual', clock: w.clock })
      await restore(target.db, {
        file: join(dir, made.file),
        key: TEST_SECRET,
        targetSecret: TEST_SECRET,
        keepKeys: false,
        clock: w.clock,
      })
      const pages = await target.db.one('SELECT count(*)::int AS n FROM pages WHERE brain_id = $1', [b.id])
      assert.equal(pages?.n, 6)
      assert.deepEqual(await anywhere(target.db, word), [])
    } finally {
      await target.drop()
      await rm(dir, { recursive: true, force: true })
    }
    for (const format of ['faithful', 'readable']) {
      const zip = await download(w, { session: cora.web }, `/v1/brains/${b.slug}/export?format=${format}`)
      const { files } = treeFromZip(zip.bytes)
      assert.ok(files.length > 3, format)
      for (const f of files) {
        assert.ok(!f.path.includes(word), f.path)
        assert.ok(!(await f.read()).toString('utf8').toLowerCase().includes(word), `${format}: ${f.path}`)
      }
    }
  })

  it('a mention broken by a purge that is not of its address does not come back, nor stops the undo', async () => {
    const b = await brain()
    await byHand(b, create('q', { body: 'Then see [[people/ana]] and [[people/pau]].' }))
    const { sleep } = await open(b, cole.key)
    await change(b, [edit('q', 1, 'Then see [[people/ana]] and [[people/eva]].')])
    await change(b, [edit('q', 2, 'See nobody.')])
    await done(sleep.id, cole.key)
    await byHand(b, create('p', { body: 'Then see [[people/ana.' }))
    await purge(b, 'p', 'Then see [[people/ana')
    await undone(sleep.id)
    const links = await w.db.query('SELECT to_address AS a FROM page_links WHERE brain_id = $1', [b.id])
    assert.deepEqual(links, [{ a: 'people/pau' }])
  })

  // The paragraph is in a page that is named, and in another that nobody names: what each says of where it leads goes with it.
  it('a purge that names one page does not stop the undo of what was done to another that had the same text', async () => {
    const secret = 'Secret paragraph of the client, see [[clients/acme]].'
    const mentions = (b: B) =>
      w.db.query(
        "SELECT p.address AS a, l.to_address AS b FROM page_links l JOIN pages p ON p.id = l.from_page WHERE l.brain_id = $1 AND kind = 'mentions' ORDER BY 1, 2",
        [b.id],
      )
    for (const how of ['in a Sleep', 'with no Sleep']) {
      const b = await brain()
      await byHand(b, create('old', { body: secret }))
      await byHand(b, create('was', { body: `Before. ${secret} And [[people/eva]].` }))
      await byHand(b, create('alone', { body: secret }))
      const sleep = how === 'in a Sleep' ? (await open(b, cole.key)).sleep : null
      const made = [
        await change(b, [create('new', { body: `${secret} And [[people/pau]].` })]),
        // It moves no text: what was there goes from under it.
        await change(b, [{ op: 'link', address: 'was', kind: 'related', to: 'new', reason: 'So.' }]),
      ]
      if (sleep) await done(sleep.id, cole.key)
      await purge(b, 'old', secret)
      assert.deepEqual(
        await mentions(b),
        [
          { a: 'new', b: 'people/pau' },
          { a: 'was', b: 'people/eva' },
        ],
        how,
      )
      if (sleep) await undone(sleep.id)
      else
        for (const id of made.reverse())
          ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${id}/undo`, {}))
      assert.deepEqual(
        (await mentions(b)).filter((x) => x.a === 'was'),
        [{ a: 'was', b: 'people/eva' }],
        how,
      )
      assert.equal((await page(b, 'was')).body, 'Before. [purged] And [[people/eva]].')
    }
  })

  // As v0.23.0 left it: the text went from a page that was not named, and what it said of its mentions stayed.
  it('nor does one of before, that left the mentions of a page as they were', async () => {
    const b = await brain()
    await byHand(b, create('old', { body: 'It was here.' }))
    await byHand(b, create('was', { body: 'Then [purged] and [[people/eva]].' }))
    await w.db.query(
      `INSERT INTO page_links (brain_id, from_page, kind, to_address)
       SELECT brain_id, id, 'mentions', 'clients/acme' FROM pages WHERE brain_id = $1 AND address = 'was'`,
      [b.id],
    )
    const { sleep } = await open(b, cole.key)
    await change(b, [{ op: 'link', address: 'was', kind: 'related', to: 'old', reason: 'So.' }])
    await done(sleep.id, cole.key)
    await purge(b, 'old', 'It was here')
    await undone(sleep.id)
  })

  it('the undo gives back the mentions that the text it puts back says, whatever was kept of them', async () => {
    const b = await brain()
    await byHand(b, create('q', { body: 'See [[people/ana]].' }))
    const { sleep } = await open(b, cole.key)
    await change(b, [edit('q', 1, 'See nobody.')])
    await done(sleep.id, cole.key)
    await w.db.query(
      `UPDATE wiki_change_parts SET links_out_before = links_out_before || '[{"kind": "mentions", "address": "people/pau"}]'
        WHERE change_id IN (SELECT id FROM wiki_changes WHERE brain_id = $1)`,
      [b.id],
    )
    await undone(sleep.id)
    const links = await w.db.query('SELECT to_address AS a FROM page_links WHERE brain_id = $1', [b.id])
    assert.deepEqual(links, [{ a: 'people/ana' }])
  })

  it('a word that only the address of a page a Sleep made has is found, and goes', async () => {
    const word = rare()
    const b = await brain()
    await kit.letWrite(b, cole.key)
    await byHand(b, create('p'))
    const { sleep } = await open(b, cole.key)
    ok(await write(b, cole.key, [create(`people/${word}`, { title: 'T', summary: 'S.', body: 'B.' })]))
    await done(sleep.id, cole.key)
    refused(await tryPurge(b, 'p', word), 409, 'text_in_address')
    await undone(sleep.id)
    const out = await purge(b, `people/${word}`, word)
    assert.equal(out.address, `people/${word}`)
    await nowhere(word)
    // One that is nowhere is still told so.
    refused(await tryPurge(b, 'p', rare()), 409, 'text_not_found')
    // With no Sleep in it, it is answered as v0.23.0 did.
    const plain = rare()
    const made = ok(
      await write(b, cole.key, [create(`people/${plain}`, { title: 'T', summary: 'S.', body: 'B.' })]),
    )
    ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${made.undo}/undo`, {}))
    refused(await tryPurge(b, 'p', plain), 409, 'text_not_found')
  })

  // A page at an address with the word, that a Sleep made and that is no more, and `z`, whose text is all that says it.
  const gone = async (word: string, body: string, o: Json = {}) => {
    const b = await brain()
    await kit.letWrite(b, cole.key)
    await byHand(b, create('z', { body }))
    const { sleep } = await open(b, cole.key)
    ok(await write(b, cole.key, [create(`people/${word}`, { title: 'T', summary: 'S.', body: 'B.' })]))
    await done(sleep.id, cole.key)
    await undone(sleep.id, o)
    return { b, sleep }
  }

  it('a name with capitals takes the address, which has none; and so does one of several texts, though another is no address', async () => {
    for (const [i, how] of ['alone', 'with another'].entries()) {
      const word = rare()
      const Word = `${word[0]?.toUpperCase()}${word.slice(1)}`
      const { b } = await gone(word, `It was ${Word} Pérez, ${Word}.`)
      ok(await tryPurge(b, 'z', i === 0 ? Word : [`${Word} Pérez`, Word]))
      await nowhere(word, how)
    }
  })

  it('what a retry of the undo of a Sleep is answered loses the address too, and is still its answer', async () => {
    const word = rare()
    const requestKey = `undo-${word}`
    const { b, sleep } = await gone(word, `It was ${word}.`, { requestKey })
    assert.ok((await anywhere(w.db, word)).includes('request_keys.receipt'))
    await purge(b, 'z', word)
    await nowhere(word)
    const again = ok(await undoSleep(sleep.id, { requestKey })) as { undone: { address: string }[] }
    const now = await w.db.one("SELECT address FROM pages WHERE brain_id = $1 AND address <> 'z'", [b.id])
    assert.match(String(now?.address), /^purged\//)
    assert.deepEqual(
      again.undone.map((x) => x.address),
      [now?.address],
    )
  })

  it('a word in an address that stays is refused, and what it is told to do works: no way out that is none', async () => {
    const b = await brain()
    await kit.letWrite(b, cole.key)
    const [inProposal, inHistory, inPage] = [rare(), rare(), rare()]
    await byHand(b, create('z', { body: `Of ${inProposal} Pérez, ${inHistory} Pérez and ${inPage} Pérez.` }))
    const how = async (word: string) =>
      String(refused(await tryPurge(b, 'z', word), 409, 'text_in_address').howToProceed)

    // In a proposal that was withdrawn, or purged, or whose page is no more: it stays.
    const made = ok(await propose(b, cole.key, [create(`people/${inProposal}`)])) as {
      undo: string
      proposal: { id: string }
    }
    ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${made.undo}/undo`, {}))
    ok(await w.callWeb(boss, 'POST', `/v1/proposals/${made.proposal.id}/purge`, { reason: 'Private.' }))
    const said = await how(inProposal)
    assert.doesNotMatch(said, /Purge or withdraw|move/i)
    assert.match(said, /stays in it, also once it is withdrawn or purged\. Or name longer words/)

    // In a page: moving it leaves the old address, and undoing what gave it that one does not.
    const page = ok(await write(b, cole.key, [create(`people/${inPage}`)])) as { undo: string }
    assert.match(await how(inPage), /undo what gave it that address: moving the page is not enough/)
    ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${page.undo}/undo`, {}))
    await purge(b, 'z', inPage)

    // In what a page linked to: with its revisions.
    const other = ok(await write(b, cole.key, [create(`people/${inHistory}`)])) as { undo: string }
    await byHand(
      b,
      create('q', { links: [{ kind: 'related', to: `people/${inHistory}` }], body: 'A greeting.' }),
    )
    await byHand(b, { op: 'unlink', address: 'q', kind: 'related', to: `people/${inHistory}`, reason: 'So.' })
    ok(
      await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${other.undo}/undo`, {
        overwrite: [`people/${inHistory}`],
      }),
    )
    assert.match(await how(inHistory), /^Purge first the revisions of that page that link to it/)
    await purge(b, 'q', 'A greeting')
    await purge(b, 'z', inHistory)

    // And the longer words, always: those of the first are in the address of its proposal alone.
    await byHand(b, create('y', { body: `Of ${inProposal} Pérez.` }))
    await purge(b, 'y', `${inProposal} Pérez`)
  })

  // A purge goes through all that a wiki was: with 80,000 pages, asking for every address of its history took a second, twice.
  it('of the addresses in the history, only those that may hold the word are asked for, however it is written', async () => {
    const b = await brain()
    await pages(b, 12)
    await change(b, [edit('p/0', 1, 'See [[people/ana-kiss]].')])
    await change(b, [edit('p/0', 2, 'See nobody.')])
    const asked: number[] = []
    const db = new Proxy(w.db, {
      get: (t, k) =>
        k === 'query'
          ? async (sql: string, params?: Params) => {
              const rows = await t.query(sql, params)
              asked.push(rows.length)
              return rows
            }
          : Reflect.get(t, k),
    })
    // The sign of the kelvin and the long s are a K and an S to whoever looks for words in any case.
    for (const word of ['ana-kiss', 'ANA-KISS', 'ana-\u212ai\u017fs']) {
      const found = await pastAddresses(db, b.id, new RegExp(word, 'giu'), [word, 'with a space'])
      assert.deepEqual(found, ['people/ana-kiss'], word)
    }
    assert.deepEqual(asked, [1, 1, 1])
  })

  it('what another brain says of the same address stays', async () => {
    const word = rare()
    const [a, b] = [await everywhere(word), await everywhere(word)]
    const its = async () =>
      JSON.stringify(
        await Promise.all(
          [
            'SELECT x FROM wiki_change_parts x JOIN wiki_changes c ON c.id = x.change_id WHERE c.brain_id = $1 ORDER BY change_id, part',
            'SELECT address FROM pages WHERE brain_id = $1 ORDER BY id',
            'SELECT r.address, r.body FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE p.brain_id = $1 ORDER BY r.page_id, r.revision',
            "SELECT from_page, to_address FROM page_links WHERE brain_id = $1 AND kind = 'mentions' ORDER BY 1, 2",
            'SELECT to_address, reason FROM wiki_health_ok WHERE brain_id = $1 ORDER BY 1',
            'SELECT to_address FROM wiki_health_ended WHERE brain_id = $1 ORDER BY 1',
            'SELECT pages FROM wiki_log WHERE brain_id = $1 ORDER BY id',
            "SELECT receipt FROM request_keys r JOIN wiki_log l ON l.id = r.receipt ->> 'logId' WHERE l.brain_id = $1 ORDER BY l.id",
          ].map((q) => w.db.query(q, [b.b.id])),
        ),
      )
    const was = await its()
    await purge(a.b, 'z', word)
    assert.equal(await its(), was)
  })

  it('E5: the comment of an undo goes with its proposal from the problems it brought back, and no other does', async () => {
    for (const how of ['the change', 'the Sleep', 'with no Sleep']) {
      const b = await brain()
      for (const i of [0, 1, 2]) await byHand(b, create(`p/${i}`, { body: `See [[nowhere/${i}]].` }))
      const sleep = how === 'with no Sleep' ? null : (await open(b, cole.key)).sleep
      const made = []
      for (const i of [0, 1, 2]) made.push(await change(b, [edit(`p/${i}`, 1, 'See.')]))
      if (sleep) await done(sleep.id, cole.key)
      const by = (id: unknown, comment: string) =>
        w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${id}/undo`, { comment })
      ok(await by(made[2], 'Kept.'))
      if (how === 'the Sleep') await undone(String(sleep?.id), { comment: 'Zoe did.' })
      else ok(await by(made[0], 'Zoe did.'))
      const [p] = await w.db.query('SELECT proposal_id AS id FROM wiki_changes WHERE id = $1', [made[0]])
      ok(await w.callWeb(boss, 'POST', `/v1/proposals/${p?.id}/purge`, { reason: 'Private.' }))
      const left = await w.db.query(
        `SELECT DISTINCT p.address, u.comment FROM wiki_health_undone u JOIN pages p ON p.id = u.page_id
          WHERE u.brain_id = $1 AND u.kind = 'broken' ORDER BY 1`,
        [b.id],
      )
      assert.deepEqual(
        left.filter((r) => r.address !== 'p/1'),
        [
          { address: 'p/0', comment: '' },
          { address: 'p/2', comment: 'Kept.' },
        ],
        how,
      )
      await nowhere('Zoe did', how)
    }
  })

  // They are gone through a hundred at a time.
  it('a paragraph with a mention, in more than a hundred pages that agents changed: each of those changes is undone after its purge', async () => {
    const b = await brain()
    const secret = `Of ${rare()}, see [[clients/acme]].`
    await byHand(b, create('old', { body: secret }))
    const made: string[] = []
    for (let g = 0; g < 8; g++) {
      const its = Array.from({ length: 15 }, (_, i) => `p/${g}-${i}`)
      for (const a of its) await byHand(b, create(a, { body: `Before. ${secret}` }))
      made.push(
        await change(
          b,
          its.map((address) => ({ op: 'link', address, kind: 'related', to: 'old', reason: 'So.' })),
        ),
      )
    }
    await purge(b, 'old', secret)
    for (const id of made) {
      const r = await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${id}/undo`, {})
      assert.equal(r.status, 200, r.text)
    }
  })

  it('a word in the address of what a page linked to: the refusal names that page', async () => {
    const word = rare()
    const b = await brain()
    await kit.letWrite(b, cole.key)
    await byHand(b, create('z', { body: `Of ${word} Pérez.` }))
    const other = ok(await write(b, cole.key, [create(`people/${word}`)])) as { undo: string }
    await byHand(b, create('q', { links: [{ kind: 'related', to: `people/${word}` }], body: 'Hi.' }))
    await byHand(b, { op: 'unlink', address: 'q', kind: 'related', to: `people/${word}`, reason: 'So.' })
    const over = { overwrite: [`people/${word}`] }
    ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${other.undo}/undo`, over))
    const e = refused(await tryPurge(b, 'z', word), 409, 'text_in_address')
    assert.ok(e.message.includes(`"people/${word}" in the history of the page "q"`), e.message)
  })

  it('a page that mentions itself has no link to itself after a purge either', async () => {
    const word = rare()
    const b = await brain()
    await byHand(b, create('own', { body: 'First.' }))
    await byHand(b, edit('own', 1, 'Before.'))
    const id = await change(b, [edit('own', 2, `As [[own]] and [[nowhere]] say, ${word}.`)])
    await purge(b, 'own', word)
    const links = await w.db.query(
      "SELECT to_address FROM page_links WHERE brain_id = $1 AND kind = 'mentions'",
      [b.id],
    )
    assert.deepEqual(links, [{ to_address: 'nowhere' }])
    ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${id}/undo`, {}))
  })
})
