// The evidence of an item in one sentence (spec learning-memory E, CA-C19; closing review N7).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { summary } from '../../web/src/lib/evidence.ts'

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
  })
  assert.equal(summary([line('unused'), line('unused'), line('unused_retracted')]).unused, 1)
  // Somebody may see the line that takes it back and not the one it takes back: never less than none.
  assert.equal(summary([line('unused_retracted'), line('used')]).unused, 0)
})

test('useful is a use; misleading and repeated count apart', () => {
  assert.deepEqual(
    summary([line('used'), line('useful'), line('misleading'), line('reinforced'), line('reinforced')]),
    { used: 2, unused: 0, misleading: 1, repeated: 2 },
  )
})
