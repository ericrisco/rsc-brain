// People and keys (spec B4): invitations, members of a brain, personal tokens, notices, and the
// administration of accounts, service accounts, settings and mail. Managing happens in the web.

import { invalid } from '../../core/errors.ts'
import {
  accountKeys,
  adminBrains,
  allowPersonEmail,
  anonymiseAuthor,
  confirmPersonEmail,
  createService,
  deleteMail,
  freePersonEmail,
  getMail,
  getSettings,
  joinBrain,
  listAccounts,
  listAuthors,
  newMainKey,
  removeAccount,
  restoreAccount,
  setMail,
  testMail,
  toCheck,
  updateAccount,
  updateSettings,
} from '../../domain/admin.ts'
import { type AuditFilters, brainAudit, exportAudit, readAudit } from '../../domain/auditlog.ts'
import { adminApps, listApps, revokeApp } from '../../domain/connections.ts'
import {
  acceptInvitation,
  invite,
  joinWithInvitation,
  listInvitations,
  lookInvitation,
  resendInvitation,
  revokeInvitation,
} from '../../domain/invitations.ts'
import { listMembers, removeMember, setMember, setNotify } from '../../domain/members.ts'
import { markNoticesRead, myNotices } from '../../domain/notices.ts'
import { managedPeople } from '../../domain/people.ts'
import { createToken, listTokens, revokeAll, revokeToken } from '../../domain/tokens.ts'
import { bool, obj } from '../input.ts'
import { publicRoute, type Req, type Route, route } from '../router.ts'
import { cookie, fromWeb } from './auth.ts'
import { ctxOf } from './brains.ts'

export const peopleRoutes: Route[] = [
  // Invitations.
  route('POST /v1/invitations', async (r) => {
    const b = obj(r.body)
    const invitations = await invite(ctxOf(r), {
      emails: b.emails ?? b.email,
      brains: b.brains,
      isAdmin: b.isAdmin,
      canCreateBrains: b.canCreateBrains,
    })
    return { status: 201, body: { invitations } }
  }),
  // By pages (cursor, limit) and status, on the server.
  route('GET /v1/invitations', async (r) => ({
    body: await listInvitations(ctxOf(r), {
      status: r.query.get('status'),
      cursor: r.query.get('cursor'),
      limit: r.query.get('limit'),
    }),
  })),
  route('POST /v1/invitations/:id/resend', async (r) => ({
    body: { invitation: await resendInvitation(ctxOf(r), r.params.id as string) },
  })),
  route('DELETE /v1/invitations/:id', async (r) => {
    await revokeInvitation(ctxOf(r), r.params.id as string)
    return { body: { revoked: r.params.id } }
  }),
  // The invitation page: the token travels in the body, never in an address that logs keep.
  publicRoute(
    'POST /v1/invitations/look',
    async (r) => ({ body: { invitation: await lookInvitation(r.db, r.clock, obj(r.body).token) } }),
    // It only reads the invitation: the maintenance gate lets it through.
    { maintenance: 'reads' },
  ),
  publicRoute('POST /v1/invitations/accept', async (r) => {
    fromWeb(r)
    const b = obj(r.body)
    const s = await acceptInvitation(
      r.db,
      r.clock,
      r.conn,
      { token: b.token, name: b.name, password: b.password },
      r.mail,
    )
    return {
      status: 201,
      body: { account: s.account, brains: s.brains, notGiven: s.notGiven },
      headers: { 'set-cookie': cookie(s.session, r.conn) },
    }
  }),
  // The same, by whoever signs in with that email already.
  route('POST /v1/invitations/join', async (r) => ({
    body: await joinWithInvitation(ctxOf(r), r.conn, obj(r.body).token),
  })),

  // Everyone the caller may manage: the administration, or a curator in their brains.
  route('GET /v1/people', async (r) => ({ body: await managedPeople(ctxOf(r)) })),

  // Members of a brain.
  route('GET /v1/brains/:slug/members', async (r) => ({
    body: await listMembers(ctxOf(r), r.params.slug as string),
  })),
  route('POST /v1/brains/:slug/members', async (r) => {
    const b = obj(r.body)
    return {
      status: 201,
      body: {
        member: await setMember(
          ctxOf(r),
          r.params.slug as string,
          { account: b.account, role: b.role },
          true,
        ),
      },
    }
  }),
  route('PUT /v1/brains/:slug/members/:account', async (r) => ({
    body: {
      member: await setMember(ctxOf(r), r.params.slug as string, {
        account: r.params.account,
        role: obj(r.body).role,
        was: obj(r.body).was,
      }),
    },
  })),
  route('DELETE /v1/brains/:slug/members/:account', async (r) => {
    const out = await removeMember(ctxOf(r), r.params.slug as string, r.params.account as string)
    return { body: { removed: r.params.account, ...out } }
  }),
  route('PUT /v1/brains/:slug/notify', async (r) => {
    const on = bool(obj(r.body), 'notifyProposals')
    if (on === undefined)
      throw invalid('"notifyProposals" is true or false.', 'Send {"notifyProposals": true}.')
    return { body: await setNotify(ctxOf(r), r.params.slug as string, on) }
  }),

  // My tokens and notices.
  route('GET /v1/me/tokens', async (r) => ({ body: { tokens: await listTokens(ctxOf(r)) } })),
  route('POST /v1/me/tokens', async (r) => {
    const b = obj(r.body)
    return {
      status: 201,
      body: await createToken(ctxOf(r), {
        name: b.name,
        perm: b.perm,
        brains: b.brains,
        allBrains: b.allBrains,
        days: b.days,
        wikiWrite: b.wikiWrite,
      }),
    }
  }),
  route('DELETE /v1/me/tokens/:id', async (r) => {
    await revokeToken(ctxOf(r), r.params.id as string)
    return { body: { revoked: r.params.id } }
  }),
  route('POST /v1/me/revoke-all', async (r) => ({ body: await revokeAll(ctxOf(r)) })),
  // `now`: the server's time, so a client compares the request times with this clock, not its own.
  route('GET /v1/me/apps', async (r) => ({
    body: { apps: await listApps(ctxOf(r)), now: new Date().toISOString() },
  })),
  route('DELETE /v1/me/apps/:id', async (r) => {
    await revokeApp(ctxOf(r), r.params.id as string)
    return { body: { revoked: r.params.id } }
  }),
  route('GET /v1/me/notices', async (r) => ({ body: await myNotices(ctxOf(r)) })),
  route('POST /v1/me/notices/read', async (r) => ({
    body: { read: await markNoticesRead(ctxOf(r), obj(r.body ?? {}).ids) },
  })),

  // The administration.
  route('GET /v1/admin/accounts', async (r) => ({ body: { accounts: await listAccounts(ctxOf(r)) } })),
  route('PATCH /v1/admin/accounts/:id', async (r) => {
    const b = obj(r.body)
    return {
      body: {
        account: await updateAccount(ctxOf(r), r.params.id as string, {
          name: b.name,
          isAdmin: b.isAdmin,
          canCreateBrains: b.canCreateBrains,
          canInvite: b.canInvite,
        }),
      },
    }
  }),
  route('POST /v1/admin/accounts/:id/remove', async (r) => ({
    body: await removeAccount(ctxOf(r), r.params.id as string),
  })),
  route('POST /v1/admin/accounts/:id/restore', async (r) => ({
    body: await restoreAccount(ctxOf(r), r.params.id as string),
  })),
  // The email a person put on themselves: that it is theirs, or taken from them for whoever it belongs to.
  route('POST /v1/admin/accounts/:id/email/confirm', async (r) => ({
    body: { account: await confirmPersonEmail(ctxOf(r), r.params.id as string, obj(r.body).email) },
  })),
  route('POST /v1/admin/accounts/:id/email/free', async (r) => ({
    body: { account: await freePersonEmail(ctxOf(r), r.params.id as string, obj(r.body).email) },
  })),
  // Or let them use it after all.
  route('POST /v1/admin/accounts/:id/email/allow', async (r) => ({
    body: { account: await allowPersonEmail(ctxOf(r), r.params.id as string, obj(r.body).email) },
  })),
  // Imported authors: listed apart, and erasable (review of PR32).
  route('GET /v1/admin/authors', async (r) => ({ body: { authors: await listAuthors(ctxOf(r)) } })),
  route('POST /v1/admin/authors/:id/anonymise', async (r) => ({
    body: { author: await anonymiseAuthor(ctxOf(r), r.params.id as string) },
  })),
  route('GET /v1/admin/accounts/:id/keys', async (r) => ({
    body: { keys: await accountKeys(ctxOf(r), r.params.id as string) },
  })),
  route('POST /v1/admin/services', async (r) => {
    const b = obj(r.body)
    const s = await createService(ctxOf(r), {
      name: b.name,
      canCreateBrains: b.canCreateBrains,
      canInvite: b.canInvite,
      brains: b.brains,
    })
    return {
      status: 201,
      body: {
        account: { id: s.id },
        key: { id: s.key.id, secret: s.key.secret },
        message: 'Copy the key now: rsc-brain shows it only this once.',
      },
    }
  }),
  route('POST /v1/admin/services/:id/keys', async (r) => {
    const k = await newMainKey(ctxOf(r), r.params.id as string, obj(r.body).name)
    return {
      status: 201,
      body: {
        key: { id: k.id, secret: k.secret },
        message: 'Copy the key now: rsc-brain shows it only this once.',
      },
    }
  }),
  route('GET /v1/admin/accounts/:id/to-check', async (r) => ({
    body: await toCheck(ctxOf(r), r.params.id as string),
  })),
  route('GET /v1/admin/accounts/:id/apps', async (r) => ({
    body: { apps: await adminApps(ctxOf(r), r.params.id as string) },
  })),
  route('DELETE /v1/admin/apps/:id', async (r) => {
    await revokeApp(ctxOf(r), r.params.id as string)
    return { body: { revoked: r.params.id } }
  }),
  route('GET /v1/admin/audit', async (r) => ({ body: await readAudit(ctxOf(r), filters(r)) })),
  // It records the export in the audit: a GET that writes, so maintenance refuses it (review of PR27).
  {
    ...route('GET /v1/admin/audit/export', async (r) => {
      const out = await exportAudit(ctxOf(r), filters(r))
      return {
        body: out.csv,
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="brain-audit-${r.clock().toISOString().slice(0, 10)}.csv"`,
          // More rows than one file holds: narrow with "from" and "to" to get the older ones.
          'x-audit-truncated': out.truncated ? 'true' : 'false',
        },
      }
    }),
    maintenance: 'writes',
  },
  route('GET /v1/brains/:slug/audit', async (r) => ({
    body: await brainAudit(ctxOf(r), r.params.slug as string, filters(r)),
  })),
  route('GET /v1/admin/brains', async (r) => ({ body: { brains: await adminBrains(ctxOf(r)) } })),
  route('POST /v1/admin/brains/:slug/join', async (r) => ({
    body: await joinBrain(ctxOf(r), r.params.slug as string),
  })),
  route('POST /v1/admin/brains/:slug/curator', async (r) => ({
    body: {
      member: await setMember(ctxOf(r), r.params.slug as string, {
        account: obj(r.body).account,
        role: 'curator',
      }),
    },
  })),
  route('GET /v1/admin/settings', async (r) => ({ body: await getSettings(ctxOf(r)) })),
  route('PUT /v1/admin/settings', async (r) => {
    const b = obj(r.body)
    return {
      body: await updateSettings(ctxOf(r), {
        base: b.base,
        name: b.name,
        publicUrl: b.publicUrl,
        curatorsInvite: b.curatorsInvite,
        rateLimit: b.rateLimit,
        factoryUrl: b.factoryUrl,
      }),
    }
  }),
  route('GET /v1/admin/mail', async (r) => ({ body: await getMail(ctxOf(r)) })),
  route('PUT /v1/admin/mail', async (r) => ({ body: await setMail(ctxOf(r), obj(r.body)) })),
  route('DELETE /v1/admin/mail', async (r) => ({ body: await deleteMail(ctxOf(r)) })),
  route('POST /v1/admin/mail/test', async (r) => ({ body: await testMail(ctxOf(r), obj(r.body).to) })),
]

function filters(r: Req): AuditFilters {
  const g = (k: string) => r.query.get(k) ?? undefined
  return {
    action: g('action'),
    actor: g('actor'),
    brain: g('brain'),
    outcome: g('outcome'),
    from: g('from'),
    to: g('to'),
    before: g('before'),
    upTo: g('upTo'),
  }
}
