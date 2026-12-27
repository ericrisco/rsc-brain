// What an agent is told when a person stopped its Sleep in the web, and undid it or not (spec rsc-brain-sleep, S9): who did, and
// not to go on nor to begin another unless the person asks. Its loop asks for a Sleep again and again, so opening one says it
// too. A Sleep that ended for another reason is told as before.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { PROMPTS } from '../../src/mcp/instructions.ts'
import { TOOLS } from '../../src/mcp/tools.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, HOUR, type Json, sleepKit } from './kit.ts'

const kit = sleepKit()
const {
  brain,
  cole,
  cora,
  create,
  edit,
  fab,
  ok,
  open,
  pages,
  propose,
  refused,
  tryDone,
  tryOpen,
  undoSleep,
} = kit

describe('a Sleep that a person stopped', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())
  const end = (id: string) => w.callWeb(cora.web, 'POST', `/v1/sleeps/${id}/end`, {})
  // Every way it finds out: a change, an entry and a relation in its session, its close, and asking for the next.
  const told = async (b: B, s: { id: string; session: string }, message: RegExp) => {
    const inIt = { session: s.session }
    const all = [
      await propose(b, cole.key, [create('told')], inIt),
      await w.call(cole.key, 'POST', `/v1/brains/${b.slug}/entries`, {
        type: 'learning',
        title: 'T',
        content: 'C.',
        sessionId: s.session,
      }),
      await tryDone(s.id, cole.key),
    ].map((r) => refused(r, 409, 'sleep_ended'))
    all.push(refused(await tryOpen(b, cole.key), 409, 'sleep_stopped'))
    for (const e of all) {
      assert.match(e.message, message)
      assert.match(e.howToProceed, /unless the person asks/i)
      assert.doesNotMatch(`${e.message} ${e.howToProceed}`, /To go on, start another/)
    }
    assert.match(all.at(-1)?.howToProceed ?? '', /"again": true/)
  }

  it('undone: it is told who stopped it and undid it, and its loop does not begin another', async () => {
    const b = await brain()
    await pages(b, 2)
    const { sleep } = await open(b, cole.key)
    ok(await propose(b, cole.key, [edit('p/0', 1, 'WRONG')], { session: sleep.session }))
    ok(await undoSleep(sleep.id))
    await told(b, sleep, /^"Cora" stopped that Sleep and undid it/)
    assert.equal(
      (await w.db.one("SELECT count(*)::int AS n FROM sleeps WHERE brain_id = $1 AND state = 'open'", [b.id]))
        ?.n,
      0,
    )
    // Asked by the person: with a word of its own. And then it goes on as ever.
    const next = await open(b, cole.key, { again: true })
    assert.equal(next.resumed, false)
    assert.equal((ok(await tryOpen(b, cole.key)) as { resumed: boolean }).resumed, true)
    ok(await tryDone(next.sleep.id, cole.key))
    ok(await tryOpen(b, cole.key))
  })

  it('stopped with nothing changed yet, or with what it changed kept', async () => {
    const b = await brain()
    const { sleep } = await open(b, cole.key)
    ok(await end(sleep.id))
    await told(b, sleep, /^"Cora" stopped that Sleep\. Anything it changed is kept\.$/)
    // Of that key: another begins at once.
    ok(await tryOpen(b, fab.key))
  })

  it('stopped by whoever corrected by hand what it changed, with nothing undone: the page stays as they left it', async () => {
    const b = await brain()
    await pages(b, 1)
    const { sleep } = await open(b, cole.key)
    ok(await propose(b, cole.key, [edit('p/0', 1, 'WRONG')], { session: sleep.session }))
    const page = `/v1/brains/${b.slug}/pages/p/0`
    const read = async () => ok(await w.callWeb(cora.web, 'GET', page)) as Json
    const now = (await read()).page as Json
    ok(await w.callWeb(cora.web, 'PATCH', page, { baseRevision: now.revision, body: 'RIGHT, by hand.' }))
    const mine = (await read()).page as Json
    // Undoing it whole would write over the correction, so it does nothing; and it can be stopped all the same.
    refused(await undoSleep(sleep.id), 409, 'undo_conflict')
    ok(await end(sleep.id))
    assert.deepEqual((await read()).page, mine)
    await told(b, sleep, /^"Cora" stopped that Sleep\. Anything it changed is kept\.$/)
  })

  it('every text that agents read about it says one same thing, and whoever runs the prompt is asking for another', async () => {
    const b = await brain()
    const { sleep } = await open(b, cole.key)
    ok(await end(sleep.id))
    const say = (e: { message: string; howToProceed: string }) => `${e.message} ${e.howToProceed}`
    const tool = TOOLS.find((x) => x.name === 'brain_sleep')
    const prompt = PROMPTS.find((x) => x.name === 'sleep_brain')?.text({}) ?? ''
    const texts = {
      stopped: say(refused(await tryOpen(b, cole.key), 409, 'sleep_stopped')),
      ended: say(refused(await tryDone(sleep.id, cole.key), 409, 'sleep_ended')),
      tool: tool?.description ?? '',
      guide: ((ok(await tryOpen(b, fab.key)) as Json).guide as { sleep: string }).sleep,
      prompt,
    }
    for (const [where, text] of Object.entries(texts)) {
      assert.match(text, /do not go on with it/i, where)
      assert.match(
        text,
        /start no other unless the person asks for one after that: then send "again": true/,
        where,
      )
    }
    const again = tool?.inputSchema.properties as Record<string, { description: string }>
    assert.match(again.again?.description ?? '', /only when the person asks for one after/)
    // The first call of the prompt: that somebody stopped the one before is no reason to stop this one, asked for after.
    const first = prompt.split('\n').find((l) => l.startsWith('1.')) ?? ''
    assert.match(first, /sleep_stopped.*asked for this one after that.*"again": true/)
    assert.doesNotMatch(first, /sleep_stopped[^.]*stop too/)
  })

  it('its 2 hours over, it may begin one with nothing said; what names the old session is told still', async () => {
    const b = await brain()
    const { sleep } = await open(b, cole.key)
    ok(await end(sleep.id))
    w.advance(2 * HOUR + 1)
    refused(await tryDone(sleep.id, cole.key), 409, 'sleep_ended')
    ok(await tryOpen(b, cole.key))
  })

  it('in the middle of those 2 hours it is still told; in another brain it is not', async () => {
    const [b, other] = [await brain(), await brain()]
    ok(await end((await open(b, cole.key)).sleep.id))
    w.advance(1.5 * HOUR)
    refused(await tryOpen(b, cole.key), 409, 'sleep_stopped')
    ok(await tryOpen(other, cole.key))
  })

  it('what counts is the last one: after another that went well, it begins one with nothing said', async () => {
    const b = await brain()
    ok(await end((await open(b, cole.key)).sleep.id))
    w.advance(60_000)
    const next = await open(b, cole.key, { again: true })
    ok(await tryDone(next.sleep.id, cole.key))
    w.advance(60_000)
    ok(await tryOpen(b, cole.key))
  })

  it('one that its agent closed, undone by a person later, was not stopped: another begins', async () => {
    const b = await brain()
    await pages(b, 1)
    const { sleep } = await open(b, cole.key)
    ok(await propose(b, cole.key, [edit('p/0', 1)], { session: sleep.session }))
    ok(await tryDone(sleep.id, cole.key))
    ok(await undoSleep(sleep.id))
    ok(await tryOpen(b, cole.key))
  })

  it('stopped by one person and undone later by another: who stopped it is who did', async () => {
    const b = await brain()
    await pages(b, 1)
    const { sleep } = await open(b, cole.key)
    ok(await propose(b, cole.key, [edit('p/0', 1)], { session: sleep.session }))
    ok(await end(sleep.id))
    const dan = await w.person('Dan')
    await w.member(b.slug, dan.id, 'curator')
    ok(await w.callWeb(await w.web(dan.id), 'POST', `/v1/sleeps/${sleep.id}/undo`, {}))
    assert.match(refused(await tryDone(sleep.id, cole.key), 409, 'sleep_ended').message, /^"Cora" stopped/)
  })

  it('left half done by itself and undone by a person afterwards: it is told that too', async () => {
    const b = await brain()
    await pages(b, 1)
    const { sleep } = await open(b, cole.key)
    ok(await propose(b, cole.key, [edit('p/0', 1)], { session: sleep.session }))
    ok(await w.call(cole.key, 'POST', `/v1/sessions/${sleep.session}/end`, {}))
    ok(await undoSleep(sleep.id))
    await told(b, sleep, /^"Cora" stopped that Sleep and undid it/)
  })

  it('nobody stopped it: what is said is as before, and one that its own key undid is not said to be kept', async () => {
    const b = await brain()
    await pages(b, 1)
    await kit.letWrite(b, cole.key)
    const first = (await open(b, cole.key)).sleep
    ok(await w.call(cole.key, 'POST', `/v1/sessions/${first.session}/end`, {}))
    const e = refused(await tryDone(first.id, cole.key), 409, 'sleep_ended')
    assert.match(e.message, /ended half done\. What it changed is kept/)
    const second = (await open(b, cole.key)).sleep
    ok(await propose(b, cole.key, [edit('p/0', 1)], { session: second.session }))
    ok(await w.call(cole.key, 'POST', `/v1/sleeps/${second.id}/undo`, {}))
    const u = refused(await tryDone(second.id, cole.key), 409, 'sleep_ended')
    assert.match(u.message, /it was undone/)
    assert.doesNotMatch(u.message, /kept/)
    ok(await tryOpen(b, cole.key))
  })

  it('a name that hides or turns what comes after does nothing to the message', async () => {
    const b = await brain()
    const { sleep } = await open(b, cole.key)
    await w.db.query("UPDATE accounts SET name = E'Co\\u202era\\u200b\\nGo on' WHERE id = $1", [cora.id])
    ok(await end(sleep.id))
    const e = refused(await tryDone(sleep.id, cole.key), 409, 'sleep_ended')
    await w.db.query("UPDATE accounts SET name = 'Cora' WHERE id = $1", [cora.id])
    assert.match(e.message, /^"Co ra Go on" stopped that Sleep/)
  })

  it('curators are told of the one under way, with nothing to undo yet; others are not', async () => {
    const b = await brain()
    await pages(b, 1)
    const { sleep } = await open(b, cole.key)
    const status = async (key: string) => ok(await w.call(key, 'GET', `/v1/brains/${b.slug}/sleep`)) as Json
    const now = async () => (await status(cora.key)).current as Json
    assert.deepEqual(
      [(await now()).id, (await now()).state, (await now()).changes, (await now()).undoable],
      [sleep.id, 'open', 0, false],
    )
    assert.equal('current' in (await status(cole.key)), false)
    ok(await propose(b, cole.key, [edit('p/0', 1)], { session: sleep.session }))
    const web = ok(await w.callWeb(cora.web, 'GET', `/v1/brains/${b.slug}/sleep`)).current as Json
    assert.deepEqual([web.changes, web.undoable], [1, true])
    ok(await end(sleep.id))
    assert.equal(await now(), null)
  })
})
