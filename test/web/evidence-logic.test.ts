// The evidence of an item in one sentence (spec learning-memory E, CA-C19; closing review N7).
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { isChange, sentence, summary } from '../../web/src/lib/evidence.ts'
import { locale } from '../../web/src/locale.ts'

afterEach(() => {
  locale.value = 'en'
})

const line = (fact: string, weight = '0.50') => ({
  fact,
  side: 'for' as const,
  weight,
  error: false,
  at: '2026-12-22T10:00:00.000Z',
  session: 'ses_1',
})

test('not used and then used in the same run is used, not both: what was taken back is not counted', () => {
  assert.deepEqual(summary([line('unused', '0.25'), line('unused_retracted', '-0.25'), line('used')]), {
    used: 1,
    unused: 0,
    misleading: 0,
    repeated: 0,
    undone: 0,
  })
  assert.equal(summary([line('unused'), line('unused'), line('unused_retracted')]).unused, 1)
  // Somebody may see the line that takes it back and not the one it takes back: never less than none.
  assert.equal(summary([line('unused_retracted'), line('used')]).unused, 0)
})

test('useful is a use; misleading and repeated count apart', () => {
  assert.deepEqual(
    summary([line('used'), line('useful'), line('misleading'), line('reinforced'), line('reinforced')]),
    { used: 2, unused: 0, misleading: 1, repeated: 2, undone: 0 },
  )
})

test('what a person undid is said, alone when no agent said anything, in both languages', () => {
  const only = [line('person_error', '1.00')]
  const both = [line('used'), ...only]
  const back = [...only, line('person_error_retracted', '-1.00')]
  assert.equal(sentence(only), 'A person undid the change that cited it.')
  assert.equal(sentence([...only, ...only]), 'A person undid 2 changes that cited it.')
  assert.equal(
    sentence(both),
    'Used in 1 session, not used in 0, never flagged misleading. A person undid the change that cited it.',
  )
  assert.equal(sentence(back), 'A person undid the change that cited it, and then brought it back.')
  assert.equal(sentence([line('used')]), 'Used in 1 session, not used in 0, never flagged misleading.')
  locale.value = 'es'
  assert.equal(sentence(only), 'Una persona deshizo el cambio que la citaba.')
  assert.equal(sentence([...only, ...only]), 'Una persona deshizo 2 cambios que la citaban.')
  assert.equal(sentence(back), 'Una persona deshizo el cambio que la citaba y luego lo recuperó.')
})

test('the key of a change is no session, and that of a run or a session is no change', () => {
  assert.deepEqual(['change:chg_1', 'ses_1', 'run:acc_1:change:2'].map(isChange), [true, false, false])
})
