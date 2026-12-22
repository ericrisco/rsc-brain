// The fixture API marks pages as the server does (test/wiki/agent-review.test.ts, «a page is reviewed by an agent only
// while nothing waits on it»): the browser tests would otherwise pass on a rule the server does not have.
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { findChange, freshWiki, keepChange, marksOf, undoChange } from './fixture/wiki.ts'

const eric = { id: 'acc_eric', name: 'Eric' }
const agent = {
  agent: 'Hermes',
  account: { id: 'acc_hermes', name: 'Hermes' },
  keyName: 'Hermes',
  reason: 'Right.',
  at: '2026-10-22T11:00:00.000Z',
}
// A change of two pages: «people/ana» it created, and «audience/retention», under which another change waits.
const two = () => {
  const w = freshWiki()
  const c = findChange(w, 'chg_fx_intros')
  assert.ok(c)
  return { w, c }
}
const UNREVIEWED = { unreviewed: true }
const BY_AGENT = { unreviewed: true, reviewedByAgent: true }

it('kept by an agent: its pages say so, but not the one with a change that waits under it', () => {
  const { w, c } = two()
  Object.assign(c, { state: 'kept_by_agent', agentReview: agent })
  assert.deepEqual(marksOf(w, 'people/ana'), BY_AGENT)
  assert.deepEqual(marksOf(w, 'audience/retention'), UNREVIEWED)
  assert.equal(keepChange(w, 'chg_fx_numbers', eric, true).status, 200)
  assert.deepEqual(marksOf(w, 'audience/retention'), BY_AGENT, 'nothing waits under it any more')
})

it('kept by an agent and undone in part: the page left waits again', () => {
  const { w, c } = two()
  Object.assign(c, { state: 'kept_by_agent', agentReview: agent })
  assert.equal(undoChange(w, c.id, eric, true, { parts: [1] }).status, 200)
  assert.equal(c.state, 'partly_undone')
  assert.deepEqual(marksOf(w, 'people/ana'), UNREVIEWED)
})

it('kept by a person and undone in part: the page left was seen by them', () => {
  const { w, c } = two()
  assert.equal(keepChange(w, c.id, eric, true).status, 200)
  assert.deepEqual(marksOf(w, 'people/ana'), {})
  assert.equal(undoChange(w, c.id, eric, true, { parts: [1] }).status, 200)
  assert.equal(c.state, 'partly_undone')
  assert.deepEqual(marksOf(w, 'people/ana'), {})
})
