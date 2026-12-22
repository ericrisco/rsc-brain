// e2e Alex round 2 (B04): one rule for times in the web. The journal, the pages and every other screen show an
// instant in the person's own time zone, as the audit does, with no «UTC» beside it.
process.env.TZ = 'Europe/Madrid'

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { localWhen } from '../../web/src/lib/admin.ts'
import { ago } from '../../web/src/lib/brains.ts'
import { setLocale } from '../../web/src/locale.ts'
import { T } from '../../web/src/text.ts'

afterEach(() => setLocale('en'))

// 23:30 UTC on the 28th is 00:30 on the 29th in Madrid.
const AT = '2026-10-28T23:30:00.000Z'

test('a date and a time read in the person’s zone, the same as the audit', () => {
  assert.equal(T.date(AT), '29 Oct 2026')
  assert.equal(T.dateTime(AT), '29 Oct 2026, 00:30')
  assert.equal(T.dateTime(AT), localWhen(AT))
  setLocale('es')
  assert.equal(T.date(AT), '29 oct 2026')
  assert.equal(T.dateTime(AT), localWhen(AT))
  assert.doesNotMatch(T.dateTime(AT), /UTC/)
})

test('an old instant, said as a date, is the day in the person’s zone', () => {
  assert.equal(ago(AT, new Date('2027-03-01T00:00:00Z')), '29 Oct 2026')
})

test('«quiet since» is a time in the person’s zone, with no UTC', () => {
  assert.doesNotMatch(T.activity.quietSince('00:30'), /UTC/)
})
