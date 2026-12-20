// Round 3 (correctness re-review): a date-only value (review date, expiry) is kept as midnight UTC of its day. West of
// UTC, read in the person's zone, it showed the day before; it reads in UTC, and its date field agrees.
process.env.TZ = 'America/New_York'

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { dayOf } from '../../web/src/lib/journal.ts'
import { setLocale } from '../../web/src/locale.ts'
import { T } from '../../web/src/text.ts'

afterEach(() => setLocale('en'))

const STORED = new Date('2026-12-21').toISOString()

test('a date-only value shows its own day in New York, as its field does', () => {
  assert.equal(dayOf(STORED), '2026-12-21')
  assert.equal(T.day(STORED), '21 Dec 2026')
  setLocale('es')
  assert.equal(T.day(STORED), '21 dic 2026')
  // A timestamp stays in the person's zone: 03:30 UTC on the 22nd is still the 21st in New York.
  setLocale('en')
  assert.equal(T.date('2026-12-22T03:30:00.000Z'), '21 Dec 2026')
})
