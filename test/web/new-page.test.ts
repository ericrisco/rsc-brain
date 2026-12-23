// What the form of a new page sends for a contributor (last review of v0.12.0): the name of the proposal never carries the
// start of a title that does not fit, for a purge of that title looks for the whole of it.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { proposalName } from '../../web/src/lib/wiki.ts'

const named = (x: string) => `New page: ${x}`

describe('the form of a new page', () => {
  it('names the proposal by the title whole, or by the address when it does not fit', () => {
    const fits = 't'.repeat(200 - named('').length)
    assert.equal(proposalName(named, fits, 'a/b'), named(fits))
    assert.equal(proposalName(named, `${fits}t`, 'a/b'), 'New page: a/b')
    const address = 'a'.repeat(200)
    assert.equal(proposalName(named, 't'.repeat(700), address), address)
  })
})
