// #81: the person's list of open brain sessions is shared by multiple Claude conversations.
import assert from 'node:assert/strict'
import { appendFile, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { type TestContext, test } from 'node:test'
import { sessionStart, stop } from '../../src/cli/hooks.ts'
import { toolResult } from '../../src/mcp/server.ts'

const mine = 'ses_aaaaaaaaaaaa'
const other = 'ses_bbbbbbbbbbbb'
const start = (id: string, name = 'mcp__rsc-brain__mem_session_start') => ({ type: 'tool_use', name, id })
const result = (id: string, session: string) => ({
  type: 'tool_result',
  tool_use_id: id,
  content: toolResult({ session: { id: session, purpose: 'test' } }).content,
})
const line = (...content: unknown[]) => JSON.stringify({ message: { content } })

async function fixture(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), 'brain-stop-'))
  const previous = process.env.RSC_BRAIN_STATE_DIR
  process.env.RSC_BRAIN_STATE_DIR = cwd
  t.after(async () => {
    if (previous === undefined) delete process.env.RSC_BRAIN_STATE_DIR
    else process.env.RSC_BRAIN_STATE_DIR = previous
    await rm(cwd, { recursive: true, force: true })
  })
  const transcript = join(cwd, 'conversation.jsonl')
  const sessions: string[] = []
  const requests = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/v1/me/sessions'))
      return Response.json({ items: sessions.map((id) => ({ id, brain: 'alpha' })) })
    return Response.json({ text: 'context' })
  })
  const options = { url: new URL('https://brain.invalid/mcp'), token: 'fixture' }
  const input = (fields: object) =>
    Readable.from([Buffer.from(JSON.stringify({ cwd, session_id: 'A', ...fields }))])
  const begin = () => sessionStart({ ...options, brain: 'alpha', input: input({}), out: () => {} })
  const finish = async (fields: object = { transcript_path: transcript }) => {
    let output = ''
    await stop({
      ...options,
      input: input(fields),
      out: (s) => {
        output += s
      },
    })
    return output
  }
  return { cwd, transcript, sessions, requests, begin, finish }
}

test('#81: a second conversation in the same brain starts after this one', async (t) => {
  const { begin, sessions, transcript, finish } = await fixture(t)
  await begin()
  sessions.push(other)
  await writeFile(transcript, line({ type: 'text', text: `Reminder: close session ${other}` }))
  assert.equal(await finish(), '')
  sessions.push(mine)
  await writeFile(transcript, [line(start('mine')), line(result('mine', mine))].join('\n'))
  assert.equal(await finish({ transcript_path: transcript, stop_hook_active: true }), '')
  const reminder = await finish()
  assert.match(reminder, /mem_session_summary/)
  assert.ok(reminder.includes(mine))
  assert.ok(!reminder.includes(other))
  assert.equal(await finish(), '', 'only once')
})

test('#81: a resumed conversation recognizes its session despite the new start snapshot', async (t) => {
  const { begin, sessions, transcript, finish } = await fixture(t)
  sessions.push(mine)
  await begin()
  sessions.push(other)
  await writeFile(
    transcript,
    [
      line(start('own', 'mem_session_start'), start('foreign', 'mem_save')),
      line(result('foreign', other)),
      line({ type: 'tool_result', tool_use_id: 'own', content: JSON.stringify({ session: { id: mine } }) }),
    ].join('\n'),
  )
  const reminder = await finish()
  assert.ok(reminder.includes(mine))
  assert.ok(!reminder.includes(other))
})

test('#81: unrelated, malformed, failed and repeated results cannot establish ownership', async (t) => {
  const { sessions, transcript, finish } = await fixture(t)
  sessions.push(other)
  await writeFile(
    transcript,
    [
      'malformed',
      line(result('unknown', other)),
      JSON.stringify({ sessionId: 'B', message: { content: [start('b')] } }),
      line(result('b', other)),
      line(start('child')),
      JSON.stringify({ isSidechain: true, message: { content: [result('child', other)] } }),
      line(start('error'), start('noise'), start('unrelated', 'not_mem_session_start')),
      line({ ...result('error', other), is_error: true }, result('unrelated', other)),
      line({ type: 'tool_result', tool_use_id: 'noise', content: `Already open: ${other}` }),
      line(result('noise', other)),
      line(start('done')),
      line(result('done', mine)),
      line(result('done', other)),
    ].join('\n'),
  )
  assert.equal(await finish(), '')
})

test('#81: unavailable transcripts stay silent, only an absent path uses the start snapshot', async (t) => {
  const { begin, sessions, cwd, transcript, requests, finish } = await fixture(t)
  sessions.push(other)
  await begin()
  sessions.push(mine)
  const before = requests.mock.callCount()
  for (const path of [transcript, cwd, null, '']) assert.equal(await finish({ transcript_path: path }), '')
  await writeFile(transcript, [line(start('mine')), line(result('mine', mine)), ''].join('\n'))
  if (process.platform !== 'win32') {
    const link = join(cwd, 'link')
    await symlink(transcript, link)
    assert.equal(await finish({ transcript_path: link }), '')
  }
  assert.equal(requests.mock.callCount(), before, 'no transcript evidence means no network request')
  const reminder = await finish({})
  assert.ok(reminder.includes(mine))
  assert.ok(!reminder.includes(other))
})

test('#81: long conversations retain evidence on both sides of an oversized line', async (t) => {
  const { sessions, transcript, finish } = await fixture(t)
  const second = 'ses_cccccccccccc'
  sessions.push(mine, other, second)
  await writeFile(transcript, [line(start('first')), line(result('first', mine)), ''].join('\n'))
  // Sparse padding avoids allocating or writing a 65 MiB string. The next full line must still be read.
  await truncate(transcript, 65 * 1024 * 1024)
  await appendFile(
    transcript,
    [
      line(start('foreign')),
      line(result('foreign', other)),
      line(start('last')),
      line(result('last', second)),
    ].join('\n'),
  )
  const reminder = await finish()
  assert.ok(reminder.includes(mine), 'the first session still belongs to this conversation')
  assert.ok(reminder.includes(second), 'the final unterminated line is also read')
  assert.ok(!reminder.includes(other), 'the suffix of an oversized line is not a new record')
})
