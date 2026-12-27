// The people manager's own decisions (spec rsc-brain-people-manager): the rows, who a filter finds, and which roles the
// screen offers. The server decides again on every change (test/accounts/people-manager.test.ts).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  accountsByEmail,
  counts,
  forAddress,
  found,
  type Invitation,
  initials,
  type Managed,
  type ManagedPerson,
  managesPeople,
  ordered,
  type Row,
  rowsOf,
  toneOf,
  whyNot,
  withoutCurator,
} from '../../web/src/lib/people.ts'

const p = (id: string, name: string, o: Partial<ManagedPerson> = {}): ManagedPerson => ({
  id,
  kind: 'person',
  name,
  email: `${id}@example.test`,
  status: 'active',
  brains: [],
  lastSeenAt: null,
  rights: { isAdmin: false, canCreateBrains: false },
  ...o,
})
const DATA: Managed = {
  scope: 'installation',
  brains: [
    { slug: 'growth', name: 'Growth', status: 'active', yourRole: 'reader' },
    { slug: 'support', name: 'Support', status: 'active', yourRole: null },
    { slug: 'old', name: 'Old', status: 'archived', yourRole: null },
  ],
  people: [
    p('eric', 'Eric', {
      rights: { isAdmin: true, canCreateBrains: true },
      brains: [{ slug: 'growth', role: 'reader' }],
      lastSeenAt: '2026-12-24T10:00:00.000Z',
    }),
    p('ines', 'Inés Álvarez', {
      brains: [{ slug: 'growth', role: 'curator' }],
      lastSeenAt: '2026-12-20T10:00:00.000Z',
    }),
    p('gone', 'Gone', {
      status: 'removed',
      brains: [
        { slug: 'growth', role: 'curator' },
        { slug: 'support', role: 'curator' },
      ],
    }),
    p('bot', 'Bot', { kind: 'service', email: null, brains: [{ slug: 'support', role: 'contributor' }] }),
  ],
}
const INVITED: Invitation[] = ['pending', 'expired', 'used', 'revoked'].map((status, i) => ({
  id: `inv_${status}`,
  email: `z${i}@example.test`,
  status,
  brains: [{ slug: 'growth', role: 'curator' }],
  isAdmin: false,
  canCreateBrains: false,
  invitedBy: 'Eric',
  linkEnded: false,
  createdAt: '2026-12-23T10:00:00.000Z',
  expiresAt: '2026-12-26T10:00:00.000Z',
}))
const rows = rowsOf(DATA, INVITED, 'eric')

describe('an email somebody put on themselves (spec own-email-and-address, D19)', () => {
  const invited = { ...INVITED[0], id: 'inv_true', email: 'Boss@example.test' } as Invitation
  const with_ = (emailConfirmed: boolean) => ({
    ...DATA,
    people: [...DATA.people, p('mal', 'Mal', { email: 'boss@example.test', emailConfirmed })],
  })
  it('is marked, and the invitation of whoever it belongs to is not hidden by them', () => {
    const is = rowsOf(with_(false), [invited], 'eric')
    assert.equal(is.find((r) => r.id === 'mal')?.unconfirmed, true)
    assert.ok(is.some((r) => r.id === 'inv_true'))
    const then = rowsOf(with_(true), [invited], 'eric')
    assert.equal(then.find((r) => r.id === 'mal')?.unconfirmed, false)
    assert.ok(!then.some((r) => r.id === 'inv_true'), 'nobody says it is open: they came in with it')
  })
  it('confirmed, the invitation is a row while it is open: it still gives what it says', () => {
    const d = with_(true)
    const mal = d.people.at(-1) as (typeof d.people)[number]
    const open = rowsOf(
      { ...d, people: [...DATA.people, { ...mal, invitationOpen: true }] },
      [invited],
      'eric',
    )
    assert.deepEqual(open.filter((r) => /^(mal|inv_true)$/.test(r.id)).length, 2)
  })
  it('whoever types it invites: it is the email of nobody here', () => {
    assert.equal(accountsByEmail(with_(false).people).has('boss@example.test'), false)
    assert.equal(accountsByEmail(with_(true).people).get('boss@example.test')?.id, 'mal')
    // One from a server that does not say it yet is as before.
    assert.ok(accountsByEmail(DATA.people).has('ines@example.test'))
  })
})
const row = (id: string) => rows.find((r) => r.id === id) as Row
const NONE = { q: '', brain: '', role: '', state: '' }
const ids = (f: Partial<typeof NONE>) => found(rows, { ...NONE, ...f }).map((r) => r.id)

describe('the rows', () => {
  it('open invitations first, then everyone by name, whoever cannot sign in last; used and withdrawn ones are not rows', () => {
    assert.deepEqual(
      rows.map((r) => r.id),
      ['inv_pending', 'inv_expired', 'bot', 'eric', 'ines', 'gone'],
    )
  })
  it('whoever has just come in is one row, also while the list of invitations is still the one of before', () => {
    const late = INVITED.map((i) => (i.status === 'pending' ? { ...i, email: 'Ines@example.test' } : i))
    assert.deepEqual(
      rowsOf(DATA, late, 'eric')
        .filter((r) => r.email?.toLowerCase() === 'ines@example.test')
        .map((r) => r.id),
      ['ines'],
    )
  })
  it('the only active curator is told: a deactivated one and an invitation do not count', () => {
    assert.equal(row('ines').brains[0]?.only, true)
    assert.equal(row('gone').brains[0]?.only, false)
    assert.equal(row('inv_pending').brains[0]?.only, false)
  })
  it('the only administrator and oneself', () => {
    assert.deepEqual([row('eric').lastAdmin, row('eric').you, row('ines').lastAdmin], [true, true, false])
  })
  it('by last seen, the most recent first and never last', () => {
    assert.deepEqual(
      ordered(rows, 'seen')
        .slice(0, 2)
        .map((r) => r.id),
      ['eric', 'ines'],
    )
  })
})

describe('finding someone', () => {
  it('by name without its accents, by several words, or by email', () => {
    assert.deepEqual(ids({ q: 'ines alva' }), ['ines'])
    assert.deepEqual(ids({ q: 'ERIC@' }), ['eric'])
  })
  it('the role is the one in the brain asked for', () => {
    assert.deepEqual(ids({ role: 'curator', brain: 'support' }), ['gone'])
    assert.deepEqual(ids({ role: 'reader', brain: 'support' }), [])
    assert.deepEqual(ids({ role: 'admin' }), ['eric'])
    assert.deepEqual(ids({ role: 'service' }), ['bot'])
  })
  it('an expired invitation is found with the invited; the counts follow the other filters', () => {
    assert.deepEqual(ids({ state: 'invited' }), ['inv_pending', 'inv_expired'])
    assert.deepEqual(counts(rows, { ...NONE, brain: 'support', state: 'active' }), {
      '': 2,
      active: 1,
      invited: 0,
      removed: 1,
    })
  })
})

describe('what is offered', () => {
  it('not another role for the only curator, nor curator for a service', () => {
    assert.equal(whyNot(row('ines'), 'growth', 'reader'), 'only-curator')
    assert.equal(whyNot(row('ines'), 'growth', 'curator'), null)
    assert.equal(whyNot(row('bot'), 'support', 'curator'), 'service')
    assert.equal(whyNot(row('bot'), 'support', 'reader'), null)
  })
  it('an administrator may name themselves, where there is a curator too: the curators are told by the server', () => {
    assert.equal(whyNot(row('eric'), 'growth', 'curator'), null)
    assert.equal(whyNot(row('eric'), 'support', 'curator'), null)
    assert.equal(whyNot(row('ines'), 'support', 'curator'), null)
  })
  it('what is searched stays out of the address when it is an email', () => {
    assert.equal(forAddress('ines gil'), 'ines gil')
    assert.equal(forAddress('ines@example.test'), '')
    assert.equal(forAddress('ines@'), '')
  })
  it('the brains in use without an active curator are the administration’s to know', () => {
    assert.deepEqual(
      withoutCurator(DATA).map((b) => b.slug),
      ['support'],
    )
    assert.deepEqual(withoutCurator({ ...DATA, scope: 'brains' }), [])
  })
  it('the page is for administrators, curators and whoever may invite', () => {
    const me = { account: { isAdmin: false, canInvite: false } }
    assert.equal(managesPeople(me, [{ role: 'contributor' }, { role: 'reader' }]), false)
    assert.equal(managesPeople(me, undefined), false)
    assert.equal(managesPeople(me, [{ role: 'reader' }, { role: 'curator' }]), true)
    assert.equal(managesPeople({ account: { isAdmin: true, canInvite: true } }, []), true)
  })
})

it('the mark of a person: initials and a colour that never changes', () => {
  assert.deepEqual(['Ana Ruiz', 'Eric', 'bo.li@example.test', ''].map(initials), ['AR', 'E', 'B', '?'])
  assert.equal(toneOf('acc_1'), toneOf('acc_1'))
  assert.ok(toneOf('acc_zz') < 6)
})
