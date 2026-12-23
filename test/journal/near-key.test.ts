// «Almost the same» only passes over what cannot change what a text says (learning-memory B1, and the decision of its last
// review): case, repeated spaces, the marks of a list, and the full stop that ends a line. Any other sign
// counts, commas and dashes too («No, use it» and «No use it»): merging two texts loses the second, and keeping a
// duplicate loses nothing.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import { nearHash, nearNormalize } from '../../src/domain/near.ts'

const same = (a: string, b: string) => nearHash('Rule', a) === nearHash('Rule', b)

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
  ['The separator is ;', 'The separator is ,'],
  ['The separator is `;`.', 'The separator is `,`.'],
  ['No, use MySQL for billing.', 'No use MySQL for billing.'],
  ['Run `git checkout -- config` first.', 'Run `git checkout config` first.'],
  ['It failed: no disk', 'It failed, no disk'],
  ['It failed - no disk', 'It failed no disk'],
  ['Deploy (on Friday)', 'Deploy on Friday'],
  ['Say "yes" to all', 'Say yes to all'],
  ['Deploy on Friday!', 'Deploy on Friday'],
  ['Deploy on Friday...', 'Deploy on Friday'],
  ['Go to /tmp/.', 'Go to /tmp/'],
  ['Run cd .', 'Run cd'],
  ['Match *.', 'Match *'],
  ['Stop.\nDeploy', 'Stop deploy'],
  ['Match *.ts,*.js', 'Match .ts,.js'],
  ['2 *3* 4', '2 3 4'],
  ['# PermitRootLogin no', 'PermitRootLogin no'],
  ['Ｒｅｌｅａｓｅ ①', 'Release 1'],
  ['We deploy on Friday?', 'We deploy on Friday.'],
  // An asterisk may be of emphasis or of what the text says: it is never told which.
  ['**Deploy** on *Friday*', 'Deploy on Friday'],
  ['Ignore *test* files', 'Ignore test files'],
  ['Pass **kwargs** on', 'Pass kwargs on'],
  ['net = - fee', 'net = fee'],
]

// The same text said with other case, spaces, punctuation or marks.
const SAME: [string, string][] = [
  ['Deploy on Friday.', ' deploy  on friday '],
  ['Deploy on Friday.\n\nThen rest.', 'Deploy on Friday\nThen rest'],
  ['- Deploy on Friday\n- Then rest', '* Deploy on Friday\n• Then rest'],
  ['1. Deploy on Friday\n2. Then rest', 'Deploy on Friday\nThen rest'],
  ['1. Deploy on Friday\n1. Then rest', '1. Deploy on Friday\n2. Then rest'],
  ['Use C++, not C#', 'use c++, not c#.'],
  // The limit of passing over case, said in DOCS.md.
  ['Delete it with git branch -D', 'Delete it with git branch -d'],
  ['Pin it to 8.11.3, then 3,5 kg at 03:00.', 'pin it to 8.11.3, then 3,5 kg at 03:00'],
  ['¡Despliega el viernes!', '¡despliega el viernes!'],
  ['The discount is 10%.', 'The discount is 10%'],
  ['caf\u00e9', 'cafe\u0301'],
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

  it('the fixed pairs: the 2 equal once normalised, and none of the other 98 nor of the 12 opposites', async () => {
    type Side = { title: string; content: string }
    const load = async (file: string) =>
      (
        JSON.parse(
          await readFile(new URL(`../fixtures/near-duplicates/${file}`, import.meta.url), 'utf8'),
        ) as { pairs: { id: string; sub: string; a: Side; b: Side }[] }
      ).pairs
    const pairs = [...(await load('pairs.json')), ...(await load('opposites.json'))]
    assert.equal(pairs.length, 112)
    assert.deepEqual(
      pairs
        .filter((p) => nearHash(p.a.title, p.a.content) === nearHash(p.b.title, p.b.content))
        .map((p) => p.id),
      pairs.filter((p) => p.sub === 'normalized-equal').map((p) => p.id),
    )
  })

  it('a long run of any sign takes no longer than its length', () => {
    const started = Date.now()
    for (const c of [
      ' ',
      '*a* ',
      '** ',
      '1. a\n',
      '*',
      '-',
      '.',
      ',',
      '"',
      ')',
      '(',
      '`',
      '!',
      '- ',
      '* ',
      '*a ',
      '1.',
    ])
      nearNormalize(c.repeat(50_000))
    assert.ok(Date.now() - started < 3_000)
  })
})
