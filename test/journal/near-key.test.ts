// «Almost the same» only passes over what the spec says it does (learning-memory B1 and its assumption of the normalised
// key): case, spaces, the punctuation of a sentence and the marks of lists and Markdown. Any other sign may be what a
// text says («-5» and «+5», «C#» and «C++»), and merging two texts loses the second: in doubt they stay apart.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import { decisive, nearHash, nearNormalize } from '../../src/domain/near.ts'

const same = (a: string, b: string) => nearHash('Rule', a) === nearHash('Rule', b)
const finger = (t: string) => decisive(`Rule\n${t}`).join(' ')

// Two texts that say different things with the same letters and digits.
const APART: [string, string][] = [
  ['Offset is -5 hours', 'Offset is +5 hours'],
  ['Offset is -5 hours', 'Offset is 5 hours'],
  ['Offset is - 5 hours', 'Offset is 5 hours'],
  ['- 5 points for a late answer', '5 points for a late answer'],
  ['Allow if age > 18', 'Allow if age < 18'],
  ['Allow if age >= 18', 'Allow if age > 18'],
  ['Use C# for the worker', 'Use C++ for the worker'],
  ['Use C# for the worker', 'Use C for the worker'],
  ['Set a == b', 'Set a != b'],
  ['Set a==b', 'Set a!=b'],
  ['✅ Deploy on Friday', '❌ Deploy on Friday'],
  ['👍 Ship it', '👎 Ship it'],
  ['Discount 10%', 'Discount 10€'],
  ['It costs $10', 'It costs €10'],
  ['Run rm ./tmp', 'Run rm /tmp'],
  ['Run rm -r /tmp/..', 'Run rm -r /tmp/'],
  ['Copy to ../data', 'Copy to ./data'],
  ['Ignore .env', 'Ignore env'],
  ['Run it with -v', 'Run it with v'],
  ['a && b', 'a || b'],
  ['Run if ! grep found', 'Run if grep found'],
  ['x & y', 'x | y'],
  ['1 + 2', '1 * 2'],
  ['10² rows', '102 rows'],
  ['The set [1, 5)', 'The set (1, 5]'],
  ['Limit is 5"', "Limit is 5'"],
  ['Range 1-5', 'Range 1.5'],
  ['- [x] signed', '- [ ] signed'],
  ['~~Deploy on Friday~~', 'Deploy on Friday'],
  ['lock_timeout is set', 'lock-timeout is set'],
  ['Branch main..dev', 'Branch main...dev'],
  ['Match *.ts', 'Match .ts'],
  ['p → q', 'p ← q'],
  ['Rate ≤ 5', 'Rate ≥ 5'],
  ['Alert when status < 200', 'Alert when status > 200'],
  ['Set a = b', 'Set a != b'],
  ['It costs 10 €', 'It costs 10 $'],
  ['2025. Annual plan', '2026. Annual plan'],
  ['2. Restart the worker', '3. Restart the worker'],
  ['1. Deploy\n3. Rest', '1. Deploy\n2. Rest'],
  ['We deploy on Friday?', 'We deploy on Friday.'],
]

// The same text said with other case, spaces, punctuation or marks.
const SAME: [string, string][] = [
  ['Deploy on Friday.', 'deploy  on friday'],
  ['Deploy on Friday!', 'Deploy on Friday'],
  ['Deploy on Friday...', 'Deploy on Friday…'],
  ['First, warm the cache; then run', 'First warm the cache, then run'],
  ['It failed: no disk', 'It failed - no disk'],
  ['It failed — no disk', 'It failed -- no disk'],
  ['It failed—no disk', 'It failed, no disk'],
  ['Deploy (on Friday)', 'Deploy on Friday'],
  ['Say "yes" to «all»', 'Say yes to “all”'],
  ["Don't deploy", 'Don’t deploy.'],
  ['- Deploy on Friday\n- Then rest', '* Deploy on Friday\n• Then rest'],
  ['1. Deploy on Friday\n2. Then rest', 'Deploy on Friday\nThen rest'],
  ['1. Deploy on Friday\n1. Then rest', '1. Deploy on Friday\n2. Then rest'],
  ['**Deploy** on *Friday*', 'Deploy on Friday'],
  ['Run `npm test` twice', 'Run npm test twice.'],
  ['Discount is 10%.', 'discount is 10%'],
  ['Use C++.', 'use c++'],
  ['¡Despliega el viernes!', 'Despliega el viernes'],
  ['Pin it to 8.11.3, then 3,5 kg at 03:00.', 'pin it to 8.11.3 then 3,5 kg at 03:00'],
]

describe('the normalised key of «almost the same» (spec learning-memory B1)', () => {
  for (const [a, b] of APART)
    it(`apart: ${JSON.stringify(a)} and ${JSON.stringify(b)}`, () => {
      assert.ok(!same(a, b), nearNormalize(a))
    })
  for (const [a, b] of SAME)
    it(`the same: ${JSON.stringify(a)} and ${JSON.stringify(b)}`, () => {
      assert.equal(nearNormalize(a), nearNormalize(b))
    })

  it('close in meaning, the sign keeps them apart too: every pair apart has another fingerprint', () => {
    for (const [a, b] of APART) assert.notEqual(finger(a), finger(b), `${a} | ${b}`)
    for (const [a, b] of SAME) assert.equal(finger(a), finger(b), `${a} | ${b}`)
  })

  it('a hyphen or an apostrophe inside a word, and «10-day» or «10 days», are not decisive', () => {
    assert.equal(finger('A blue-green deploy'), finger('A blue green deploy'))
    assert.equal(finger("It's kept"), finger('It is kept'))
    assert.equal(finger('A 10-day limit'), finger('A limit of 10 days'))
    assert.equal(finger("It doesn't run"), finger('It does not run'))
    assert.equal(finger("It can't run"), finger('It cannot run'))
  })

  it('the fixed pairs: all 10 equal once normalised, none of the 50 distinct; no wording lost to its fingerprint', async () => {
    type Side = { title: string; content: string }
    const { pairs } = JSON.parse(
      await readFile(new URL('../fixtures/near-duplicates/pairs.json', import.meta.url), 'utf8'),
    ) as { pairs: { id: string; kind: string; sub: string; a: Side; b: Side }[] }
    const equal = pairs.filter((p) => nearHash(p.a.title, p.a.content) === nearHash(p.b.title, p.b.content))
    assert.deepEqual(
      equal.map((p) => p.id),
      pairs.filter((p) => p.sub === 'normalized-equal').map((p) => p.id),
    )
    const text = (s: Side) => decisive(`${s.title}\n${s.content}`).join(' ')
    const split = pairs.filter((p) => p.kind === 'paraphrase' && text(p.a) !== text(p.b)).map((p) => p.id)
    assert.ok(split.length <= 10, `gate B needs 40 of 50 with meaning on; the fingerprint parts ${split}`)
  })

  it('a long run of any sign takes no longer than its length', () => {
    const started = Date.now()
    for (const c of ['*', '-', '.', ',', '"', ')', '(', '`', '!', '- ', '* ', '*a ', '1.'])
      nearNormalize(c.repeat(50_000))
    assert.ok(Date.now() - started < 3_000)
  })
})
