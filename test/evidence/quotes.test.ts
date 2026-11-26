// Review round 3 of spec learning-memory (H-2): when an entry is purged, which misleading notes quote it. A note quotes
// it when it holds six words in a row of its text (any six), or its whole title when that title is long enough to be
// its own (24 characters or more); a short text counts only whole and long. A note that only shares a word or a short
// title does not.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { quotes } from '../../src/domain/quotes.ts'

const LONG = `${'The release train leaves every Tuesday at noon and nobody boards late. '.repeat(4)}The staging cluster for lynx was rebuilt in October with three nodes behind the old balancer. ${'Ask the platform team before you change anything in the balancer or its certificates. '.repeat(4)}`

describe('which notes quote a purged entry (review round 3, H-2)', () => {
  it('the long entry is over 500 characters', () => assert.ok(LONG.length > 500))

  it('a note quoting one sentence of a long entry quotes it', () => {
    assert.ok(
      quotes(
        'It said the staging cluster for lynx was rebuilt in October, which is false.',
        'Infra notes',
        LONG,
      ),
    )
  })

  it('six words in a row are enough, case and punctuation aside; five are not', () => {
    assert.ok(quotes('…THE STAGING CLUSTER, FOR LYNX WAS…', 'x', LONG))
    assert.ok(!quotes('the staging cluster for lynx', 'x', LONG))
  })

  it('a short title like «Deploy» does not empty notes that only use the word', () => {
    assert.ok(!quotes('Deploy failed today because of the balancer.', 'Deploy', 'Deploy on Fridays.'))
  })

  it('a title of 24 characters or more, quoted whole, is enough', () => {
    assert.ok(
      quotes(
        'See «Marten certificate until the 24th» — wrong.',
        'Marten certificate until the 24th',
        'Short.',
      ),
    )
    assert.ok(!quotes('Marten certificate', 'Marten certificate until the 24th', 'Short.'))
  })

  it('a short text counts only whole, and only when it is long enough', () => {
    assert.ok(quotes('It said Call Lucía at 600 111 222. instead.', 'Phone', 'Call Lucía at 600 111 222.'))
    assert.ok(!quotes('Rotate keys, it said.', 'Keys', 'Rotate keys.'))
  })

  // Closing review T2-R2 and T2-T1.
  it('a short title quoted as a whole unit is enough; the bare word is not', () => {
    assert.ok(quotes('This contradicts "Deploy".', 'Deploy', 'Deploy on Fridays.'))
    assert.ok(quotes('It cited «Deploy» as the rule.', 'Deploy', 'Deploy on Fridays.'))
    assert.ok(quotes("It cited 'deploy' as the rule.", 'Deploy', 'Deploy on Fridays.'))
    assert.ok(!quotes('deploy failed', 'Deploy', 'Deploy on Fridays.'))
    assert.ok(!quotes('It said "Deploy failed on Friday".', 'Deploy', 'Deploy on Fridays.'))
    assert.ok(!quotes("Don't deploy, it's 'risky'.", 'Deploy', 'Deploy on Fridays.'))
  })

  it('a short title of several words counts inside a quoted part', () => {
    assert.ok(quotes('It said “Staging DB on port 5433 is open”.', 'Staging DB on port 5433', 'Short.'))
    assert.ok(!quotes('Staging DB on port 5433 was wrong.', 'Staging DB on port 5433', 'Short.'))
    // Apostrophes are not quotation marks.
    assert.ok(!quotes("Don't deploy on Fridays, it's risky.", 'Deploy on Fridays', 'Short.'))
  })

  it('a short text quoted whole counts too, and a long enough short text counts bare', () => {
    assert.ok(quotes('Login said "hunter2-prod".', 'VPN', 'hunter2-prod'))
    // Five words, 27 characters: whole and long enough, so it counts bare.
    assert.ok(
      quotes('The pass was hunter2-prod-2026-vpn-pass! all along.', 'VPN', 'hunter2-prod-2026-vpn-pass!'),
    )
  })

  it('exactly 24 characters is long enough, and composed and decomposed accents match', () => {
    const t = 'Abcdefghij klmnopqrstuvw'
    assert.equal(t.length, 24)
    assert.ok(quotes(`see ${t} now`, t, 'Short.'))
    const nfc = 'Configuración del clúster'
    assert.ok(nfc.length >= 24)
    assert.ok(quotes(`see ${nfc.normalize('NFD')} now`, nfc, 'Short.'))
  })
})
