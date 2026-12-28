// Spec B5 «La API» and CA18: version 1 of the API is a contract. The routes of /v1 and the main fields
// of their answers are pinned here: removing or renaming one fails this test, so a breaking change has
// to become /v2 and leave /v1 working. The description at /v1/openapi.json is generated from the same
// route table, so it cannot leave a route out, and it documents the pinned fields.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { hashPassword } from '../../src/auth/password.ts'
import { hashSecret } from '../../src/auth/secrets.ts'
import { stepOf, totpAt } from '../../src/auth/totp.ts'
import { VERSION } from '../../src/core/version.ts'
import { ROUTES } from '../../src/http/app.ts'
import { backup } from '../../src/ops/backup/backup.ts'
import { EXPORT_LIMITS, EXPORT_STATE } from '../../src/ops/export/export.ts'
import { IMPORT_LIMITS, IMPORT_STATE } from '../../src/ops/import/import.ts'
import { png, SVG } from '../helpers/images.ts'
import { skipPg } from '../helpers/pg.ts'
import { type Call, type World, world } from '../helpers/world.ts'
import { ERROR_STATUS, V1 } from './v1.ts'

const WEB = { 'x-requested-with': 'rsc-brain-web' }
const PW = 'correct horse battery staple'
const tokenOf = (link: unknown) => /#token=([A-Za-z0-9_-]+)/.exec(String(link))?.[1] ?? ''

// The fields a program relies on in the main answers. `[]` marks the items of a list.
const SHAPES: Record<string, Record<string, string[]>> = {
  'GET /v1/me': {
    account: [
      'id',
      'kind',
      'name',
      'email',
      'emailConfirmed',
      'isAdmin',
      'canCreateBrains',
      'canInvite',
      'totp',
    ],
    key: ['id', 'kind', 'perm', 'ref', 'agent'],
    installation: ['name', 'factoryUrl'],
  },
  'POST /v1/brains': {
    brain: ['id', 'slug', 'name', 'description', 'purpose', 'status', 'createdAt', 'updatedAt'],
  },
  'GET /v1/brains': {
    'brains[]': [
      'id',
      'slug',
      'name',
      'purpose',
      'status',
      'role',
      'stats',
      'notifyProposals',
      'createdByYou',
    ],
    'brains[].stats': ['pages', 'entries', 'uncompiled', 'conflicts', 'pendingProposals', 'lastActivityAt'],
  },
  'GET /v1/home': {
    '': ['brains', 'latest'],
    'brains[]': ['slug', 'own', 'week', 'areas', 'areasLeft', 'between'],
    'brains[].week[]': ['at', 'uses'],
    'latest[]': ['brain', 'at', 'kind', 'who', 'client', 'onBehalf', 'label', 'to', 'times'],
  },
  // Home and the overview of a brain (spec B6, PR18: G5, G7, G8).
  'GET /v1/brains/{slug}': {
    brain: ['id', 'slug', 'name', 'purpose', 'status', 'role', 'stats', 'notifyProposals', 'createdByYou'],
    'brain.stats': ['pages', 'entries', 'uncompiled', 'conflicts', 'pendingProposals', 'lastActivityAt'],
  },
  'GET /v1/brains/{slug}/charts': {
    '': [
      'days',
      'step',
      'own',
      'points',
      'before',
      'added',
      'keys',
      'keysLeft',
      'types',
      'links',
      'areas',
      'areasLeft',
      'read',
    ],
    'points[]': ['at', 'reads', 'searches', 'contexts', 'changes', 'pages', 'entries'],
  },
  'GET /v1/brains/{slug}/pulse': {
    '': ['now', 'since', 'until', 'own', 'lastAt', 'recent', 'who', 'where', 'cells'],
    recent: ['minutes', 'reads', 'searches', 'writes', 'wiki'],
    'who[]': ['kind', 'id', 'name', 'client', 'service', 'lastAt', 'keys'],
    'where[]': ['kind', 'area', 'title', 'areas'],
  },
  'GET /v1/brains/{slug}/pulse/areas': {
    '': ['total', 'items'],
    'items[]': ['area', 'title', 'times'],
  },
  'GET /v1/brains/{slug}/overview': {
    '': ['cursor', 'stats', 'todaySessions', 'pending', 'health', 'firstSteps'],
    stats: ['pages', 'entries', 'uncompiled', 'conflicts', 'pendingProposals', 'lastActivityAt'],
    'todaySessions[]': [
      'id',
      'who',
      'client',
      'purpose',
      'ref',
      'status',
      'entries',
      'summary',
      'openedAt',
      'lastActivityAt',
    ],
    'pending[]': ['id', 'title', 'agent', 'opCount', 'old', 'createdAt'],
    health: ['orphans', 'broken', 'conflicts', 'stale', 'unavailableSources', 'long', 'similarTitles'],
    firstSteps: ['agentConnected', 'firstEntry', 'imported'],
  },
  // Inviting people and making reset links from the web (spec B4 through B6, PR18).
  'POST /v1/invitations': {
    'invitations[]': ['id', 'email', 'link', 'expiresAt', 'mailed', 'mailError'],
  },
  'GET /v1/invitations': {
    '': ['invitations', 'next'],
    'invitations[]': [
      'id',
      'email',
      'status',
      'brains',
      'isAdmin',
      'canCreateBrains',
      'invitedBy',
      'createdAt',
      'expiresAt',
      'linkEnded',
    ],
  },
  'POST /v1/invitations/{id}/resend': {
    invitation: ['id', 'email', 'link', 'expiresAt', 'mailed', 'mailError'],
  },
  'DELETE /v1/invitations/{id}': {
    '': ['revoked'],
  },
  'GET /v1/people': {
    '': ['scope', 'brains', 'people'],
    'brains[]': ['slug', 'name', 'status', 'yourRole'],
    'people[]': [
      'id',
      'kind',
      'name',
      'email',
      'emailConfirmed',
      'emailToConfirm',
      'emailsTakenOff',
      'invitationOpen',
      'status',
      'brains',
      'lastSeenAt',
      'rights',
    ],
  },
  'GET /v1/admin/accounts': {
    'accounts[]': [
      'id',
      'kind',
      'name',
      'email',
      'isAdmin',
      'canCreateBrains',
      'status',
      'brains',
      'roles',
      'lastSeenAt',
      'createdAt',
    ],
  },
  // Brain settings and the administration of service accounts (B6 PR25a, G11).
  'GET /v1/brains/{slug}/wiki/settings': {
    '': [
      'guide',
      'guideDefault',
      'customGuide',
      'usageNote',
      'usageNoteDefault',
      'meaningExcluded',
      'staleDays',
      'longChars',
      'maintenanceEvery',
    ],
  },
  'PUT /v1/brains/{slug}/wiki/settings': {
    '': ['guide', 'customGuide', 'usageNote', 'meaningExcluded'],
  },
  'GET /v1/admin/accounts/{id}/to-check': {
    '': ['staysOpen', 'mail', 'services'],
    mail: ['at', 'host'],
    'services[]': ['id', 'name'],
  },
  'GET /v1/admin/accounts/{id}/keys': {
    'keys[]': ['id', 'kind', 'name', 'last4', 'createdAt', 'lastUsedAt', 'status'],
  },
  'POST /v1/admin/services': {
    '': ['account', 'key'],
    key: ['id', 'secret'],
  },
  'POST /v1/admin/services/{id}/keys': {
    key: ['id', 'secret'],
  },
  'POST /v1/admin/accounts/{id}/reset-link': {
    '': ['link', 'expiresAt', 'recovery'],
  },
  'GET /v1/admin/brains': {
    'brains[]': ['slug', 'name', 'status', 'members', 'curators', 'pendingCurator', 'youAreMember'],
  },
  // The rest of the administration (PR25b): G4, mail, meaning search, G14, G3.
  'GET /v1/admin/settings': {
    '': [
      'name',
      'publicUrl',
      'curatorsInvite',
      'rateLimit',
      'rateLimitDefault',
      'rateLimitMin',
      'rateLimitMax',
      'factoryUrl',
    ],
  },
  'PUT /v1/admin/settings': {
    '': ['name', 'rateLimit', 'factoryUrl'],
  },
  'GET /v1/admin/mail': {
    '': ['configured', 'settings', 'base', 'recent', 'failures'],
    settings: ['host', 'port', 'secure', 'user', 'hasPassword', 'from'],
  },
  'GET /v1/admin/meaning': {
    '': ['enabled', 'provider', 'available', 'providers', 'warning', 'progress'],
    'providers[]': ['name', 'label', 'needs', 'source', 'last4', 'url', 'urlHidden', 'unreadable', 'model'],
  },
  'GET /v1/admin/system': {
    '': [
      'version',
      'startedAt',
      'database',
      'meaning',
      'streams',
      'mail',
      'disk',
      'maintenance',
      'backups',
      'keyId',
      'release',
    ],
    database: ['ok', 'migration'],
    streams: ['open', 'max'],
    disk: ['backupsFree', 'databaseBytes'],
    backups: ['lastOk', 'lastFailure', 'lastWarning'],
    release: ['installed', 'latest', 'notes', 'checkedAt', 'newer'],
    update: ['mode', 'factoryUrl', 'requested', 'running', 'attempts', 'refused', 'rollbackFailed', 'last'],
  },
  // B7 PR30 (plan §3.4): the copies, the installation key and restoring, from the web.
  'GET /v1/admin/backups': {
    '': [
      'configured',
      'items',
      'lastOk',
      'lastFailure',
      'lastWarning',
      'keyId',
      'schedule',
      'lastUpdate',
      'running',
    ],
    'items[]': ['id', 'createdAt', 'bytes', 'reason', 'keyId', 'needsOldKey'],
    schedule: ['at', 'keep', 'timezone'],
  },
  'POST /v1/admin/backups': { '': ['id'] },
  'GET /v1/admin/backups/{id}/impact': { '': ['copyAt', 'copyLastWriteAt', 'lastWriteAt', 'lostWrites'] },
  'POST /v1/admin/backups/{id}/restore': {
    '': ['copyAt', 'restoredAt', 'preRestore', 'ended'],
    ended: ['invitations', 'resets'],
  },
  'POST /v1/admin/installation-key': { '': ['key', 'keyId'] },
  'POST /v1/admin/update': { '': ['requested', 'to'] },
  'POST /v1/admin/update/retry': { '': ['requested', 'to'] },
  'POST /v1/setup/key': { '': ['key', 'keyId'] },
  // B7 (C20): what an outside watcher reads; never the version (a valid key adds it: test/http/health.test.ts).
  'GET /v1/health': {
    '': ['ok', 'database', 'maintenance'],
  },
  'PUT /v1/admin/branding/logo': {
    logo: ['url', 'updatedAt'],
  },
  'POST /v1/brains/{slug}/sessions': {
    session: ['id', 'brainId', 'purpose', 'ref', 'status', 'openedAt', 'closedAt'],
  },
  'POST /v1/brains/{slug}/entries': {
    receipt: ['entryId', 'revision', 'at', 'deduplicated', 'repeatCount', 'redactions', 'similar'],
  },
  'GET /v1/entries/{id}': {
    // Review of PR20: the session it is in, named by its purpose.
    '': ['entry', 'relations', 'session'],
    session: ['id', 'purpose', 'day', 'client', 'author'],
    entry: [
      'id',
      'brainId',
      'sessionId',
      'type',
      'topic',
      'title',
      'content',
      'appliesTo',
      'tags',
      'refs',
      'authorId',
      'ref',
      'revision',
      'repeatCount',
      'pinned',
      'reviewAfter',
      'expiresAt',
      'state',
      'supersededBy',
      'compiled',
      'createdAt',
      'updatedAt',
      // The journal in the web (spec B6, PR20): who wrote it and with what, and who forgot it.
      'author',
      'onBehalf',
      'client',
      'forgotten',
    ],
    'entry.author': ['id', 'name'],
    'relations[]': ['id', 'kind', 'status', 'direction', 'other', 'reason', 'by', 'createdAt'],
    'relations[].other': ['id', 'title', 'type', 'state'],
  },
  'GET /v1/search': {
    '': ['items', 'next'],
    // Spec B6 «Search» (PR23): each result says why it is there (B3), and its type and state.
    'items[]': ['kind', 'id', 'brain', 'title', 'snippet', 'at', 'type', 'state', 'why', 'reason'],
  },
  // Spec B6 «Health» (PR23): the sections of B2, each item naming the page where it is fixed.
  'GET /v1/brains/{slug}/cleanup': {
    '': ['list', 'note', 'guide', 'proposals', 'pages', 'unknown', 'free'],
    list: ['id', 'until', 'total', 'remaining'],
    'proposals[]': ['id', 'title', 'reason', 'by', 'agent', 'createdAt', 'parts'],
    'pages[]': ['id', 'address', 'title', 'revision', 'why', 'corrections', 'problems', 'moreProblems'],
  },
  'POST /v1/brains/{slug}/cleanup': {
    '': ['sleep', 'resumed', 'permit', 'again', 'guide'],
    sleep: ['id', 'session', 'state', 'until', 'pages'],
    permit: ['id', 'how', 'until', 'proposals', 'pages'],
    'permit.pages[]': ['id', 'address'],
  },
  'GET /v1/brains/{slug}/wiki/health': {
    '': [
      'orphans',
      'broken',
      'conflicts',
      'stale',
      'unavailableSources',
      'long',
      'similarTitles',
      'maintenance',
    ],
    maintenance: ['suggested', 'approvalsSince', 'every'],
  },
  'GET /v1/brains/{slug}/context': {
    '': ['text', 'chars', 'included', 'omitted', 'max'],
  },
  'GET /v1/brains/{slug}/proposals': {
    '': ['items', 'next'],
  },
  // What waits in all the brains one curates (spec rsc-brain-one-queue).
  'GET /v1/proposals': {
    '': ['items', 'total', 'next', 'brains', 'reasons', 'lastDecisionAt', 'mark'],
    'items[]': [
      'id',
      'title',
      'reason',
      'status',
      'old',
      'agent',
      'authorId',
      'authorName',
      'createdAt',
      'opCount',
      'waiting',
      'reasons',
      'brain',
    ],
    'items[].brain': ['slug', 'name'],
    'brains[]': ['slug', 'name', 'count'],
    'reasons[]': ['reason', 'count'],
  },
  // The inbox of the web (PR21): a page of proposals with who proposed and decided, and the count of each
  // status on the first page; the review a person reads before deciding; what a decision answers.
  'GET /v1/brains/{slug}/proposals +inbox': {
    '': ['items', 'next', 'total'],
    'items[]': [
      'id',
      'title',
      'reason',
      'status',
      'old',
      'agent',
      'authorId',
      'authorName',
      'decidedBy',
      'decidedByName',
      'decidedAt',
      'comment',
      'createdAt',
      'opCount',
    ],
    counts: [
      'pending',
      'approved',
      'partially_approved',
      'returned',
      'withdrawn',
      'superseded',
      'applied',
      'partially_applied',
      'stale',
    ],
  },
  'GET /v1/proposals/{id}/review': {
    '': ['proposal', 'fingerprint', 'ops', 'warnings', 'canDecide', 'purges', 'sourceEntries'],
    proposal: ['id', 'title', 'reason', 'status', 'old', 'agent', 'authorName', 'decidedByName', 'collected'],
    'sourceEntries[]': ['id', 'title', 'state'],
    'ops[]': ['index', 'op', 'status', 'corrected', 'before', 'after', 'dependsOn', 'stale', 'warnings'],
  },
  'POST /v1/proposals/{id}/approve': {
    '': ['proposal', 'ops', 'applied'],
    proposal: ['id', 'status', 'decidedBy', 'decidedByName', 'decidedAt', 'comment'],
    'ops[]': ['index', 'op', 'status'],
    'applied[]': ['pageId', 'address', 'revision'],
  },
  'POST /v1/proposals/{id}/return': {
    '': ['proposal', 'ops', 'applied'],
    proposal: ['id', 'status', 'decidedBy', 'decidedByName', 'decidedAt', 'comment'],
  },
  'GET /v1/brains/{slug}/trail': {
    '': ['items', 'next'],
  },
  'GET /v1/connect': {
    '': ['mcpUrl', 'tokenEnv', 'tokenPlaceholder', 'agents'],
    'agents[]': ['id', 'name', 'signIn', 'token', 'reminder', 'check'],
  },
  'GET /v1/me/sessions': {
    'items[]': ['id', 'brainId', 'brain', 'status', 'openedAt', 'lastActivityAt'],
  },
  'GET /v1/branding': {
    '': ['name', 'logo', 'setupRequired', 'canSendMail'],
  },
  // The screens before a session (spec B6, PR17): the web's fixture answers them in CI, so the real
  // server's answers are pinned here (plan risk 2: a fixture that drifts lets CI pass with the web broken).
  'GET /v1/setup': {
    '': ['done', 'connection', 'warning'],
    connection: ['encrypted', 'local'],
  },
  'POST /v1/setup': {
    '': ['done', 'publicUrl', 'warning', 'adminId'],
  },
  'POST /v1/auth/login': {
    account: ['id', 'name', 'email', 'isAdmin'],
  },
  // The second step: signing in with the authenticator code answers the same.
  'POST /v1/auth/login +code': {
    account: ['id', 'name', 'email', 'isAdmin'],
  },
  'POST /v1/auth/logout': {
    '': ['signedOut'],
  },
  'POST /v1/invitations/look': {
    invitation: ['email', 'hasAccount', 'accountOff', 'installation', 'brains', 'isAdmin', 'expiresAt'],
  },
  'POST /v1/invitations/accept': {
    '': ['account', 'brains'],
    account: ['id', 'name', 'email', 'isAdmin'],
    'brains[]': ['slug', 'name', 'role'],
  },
  'POST /v1/invitations/join': {
    '': ['account', 'brains', 'notGiven'],
    account: ['id', 'name', 'email', 'isAdmin'],
    'brains[]': ['slug', 'name', 'role'],
  },
  'POST /v1/admin/accounts/{id}/email/confirm': {
    account: ['id', 'email', 'emailConfirmed'],
  },
  'POST /v1/admin/accounts/{id}/email/free': {
    account: ['id', 'email', 'emailConfirmed'],
  },
  'POST /v1/admin/accounts/{id}/email/allow': {
    account: ['id', 'email', 'emailConfirmed'],
  },
  'POST /v1/auth/reset': {
    '': ['message'],
  },
  'POST /v1/auth/reset/look': {
    '': ['valid', 'recovery'],
  },
  'POST /v1/auth/reset/confirm': {
    '': ['reset', 'recovery'],
  },
  // The profile (spec B6, PR24): the fixture answers these in CI.
  'GET /v1/me/tokens': {
    'tokens[]': [
      'id',
      'expired',
      'name',
      'last4',
      'perm',
      'allBrains',
      'brains',
      'createdAt',
      'expiresAt',
      'expiresSoon',
      'lastUsedAt',
      'lastClient',
    ],
  },
  'DELETE /v1/me/tokens/{id}': { '': ['revoked'] },
  'GET /v1/me/apps': {
    '': ['apps', 'now'],
    'apps[]': [
      'id',
      'name',
      'nameNote',
      'brains',
      'perm',
      'createdAt',
      'lastUsedAt',
      'lastRequestAt',
      'endsAt',
      'ended',
    ],
  },
  'DELETE /v1/me/apps/{id}': { '': ['revoked'] },
  'PUT /v1/brains/{slug}/notify': { '': ['notifyProposals'] },
  'POST /v1/me/totp': { '': ['secret', 'otpauthUrl'] },
  'POST /v1/me/totp/confirm': { '': ['enabled'] },
  'DELETE /v1/me/totp': { '': ['enabled'] },
  'POST /v1/auth/logout-everywhere': { '': ['signedOut'] },
  'POST /v1/me/revoke-all': { '': ['tokens', 'apps'] },
  // The journal in the web (spec B6, PR20; plan G12): the fixture answers these in CI.
  'GET /v1/brains/{slug}/sessions': {
    // facets come with the first page only (not required by the description), and are pinned below.
    '': ['items', 'total', 'next', 'liveFrom'],
    'items[]': [
      'id',
      'brainId',
      'purpose',
      'ref',
      'status',
      'day',
      'client',
      'author',
      'entries',
      'summary',
      'openedAt',
      'lastActivityAt',
      'closedAt',
      // Review of PR20: the entries of it forgotten since, so its count of entries never drops unexplained.
      'forgotten',
      // F1-PR2: opened by a service account, so its reference may link to an rsc-factory run.
      'viaService',
    ],
    'items[].author': ['id', 'name'],
    facets: ['clients', 'authors'],
  },
  // What a service asks for the people it serves (plan rsc-factory-brain §3.1, F1-PR2): rsc-factory reads these.
  'POST /v1/access': {
    '': ['person', 'brains'],
    person: ['found'],
    'brains[]': ['slug', 'serviceRole', 'personRole'],
  },
  'POST /v1/brains/{slug}/invitations': {
    'invited[]': ['email', 'status'],
  },
  'GET /v1/brains/{slug}/members': {
    '': ['members', 'former', 'pendingCurator'],
    'members[]': ['accountId', 'kind', 'name', 'email', 'emailConfirmed', 'role'],
  },
  'GET /v1/sessions/{id}': {
    session: [
      'id',
      'purpose',
      'ref',
      'status',
      'day',
      'client',
      'author',
      'entries',
      'forgotten',
      'summary',
      'openedAt',
    ],
  },
  'GET /v1/brains/{slug}/entries': {
    '': ['items', 'total', 'next'],
    'items[]': [
      'id',
      'type',
      'title',
      'content',
      'tags',
      'state',
      'pinned',
      'revision',
      'createdAt',
      // Review of PR20: an open conflict about it, for its badge in a session.
      'conflict',
    ],
  },
  'GET /v1/entries/{id} +history': {
    'history[]': [
      'revision',
      'type',
      'title',
      'content',
      'appliesTo',
      'tags',
      'refs',
      'authorId',
      'authorName',
      'createdAt',
    ],
  },
  'POST /v1/brains/{slug}/corrections': {
    receipt: ['entryId', 'revision', 'at', 'deduplicated', 'repeatCount', 'redactions', 'similar'],
  },
  'PATCH /v1/entries/{id}': {
    entry: ['id', 'type', 'title', 'content', 'revision', 'state', 'updatedAt'],
  },
  'POST /v1/entries/{id}/forget': { entry: ['id', 'state', 'revision'] },
  'POST /v1/entries/{id}/recover': { entry: ['id', 'state', 'revision'] },
  'POST /v1/entries/{id}/pin': { entry: ['id', 'pinned'] },
  'POST /v1/entries/{id}/unpin': { entry: ['id', 'pinned'] },
  'POST /v1/entries/{id}/schedule': { entry: ['id', 'reviewAfter', 'expiresAt'] },
  'POST /v1/brains/{slug}/relations': {
    relation: ['id', 'fromId', 'toId', 'kind', 'status', 'reason', 'createdBy', 'createdAt'],
  },
  'GET /v1/brains/{slug}/conflicts': {
    '': ['conflicts', 'total', 'next'],
    'conflicts[]': ['relation', 'from', 'to', 'why'],
    'conflicts[].relation': ['id', 'fromId', 'toId', 'kind', 'status', 'reason', 'createdBy', 'createdAt'],
    'conflicts[].from': [
      'id',
      'type',
      'title',
      'content',
      'state',
      'createdAt',
      'author',
      'client',
      'session',
    ],
    'conflicts[].from.session': ['id', 'purpose', 'day'],
  },
  'GET /v1/brains/{slug}/forgotten': {
    '': ['items', 'total', 'next'],
    'items[]': ['id', 'type', 'title', 'content', 'state', 'author', 'forgotten'],
    'items[].forgotten': ['by', 'reason', 'at'],
  },
  'GET /v1/brains/{slug}/to-review': {
    '': ['items', 'total', 'next'],
    'items[]': ['id', 'type', 'title', 'content', 'reviewAfter', 'author'],
  },
  // The wiki in the web (spec B6, PR19): the fixture answers these in CI, so the real answers are pinned.
  'GET /v1/brains/{slug}/wiki/pages': {
    '': ['items', 'next', 'total'],
    'items[]': ['address', 'title', 'type', 'status', 'tags', 'in', 'out', 'updatedAt'],
  },
  // The graph (PR22): the fixture answers it in CI with the server's own graphView.
  'GET /v1/brains/{slug}/wiki/graph': {
    '': ['mode', 'prefix', 'total', 'kinds', 'nodes', 'edges', 'across', 'groups', 'groupEdges'],
  },
  'GET /v1/brains/{slug}/wiki/graph +prefix': {
    '': ['mode', 'prefix', 'total', 'kinds', 'nodes', 'edges', 'across', 'groups', 'groupEdges'],
    'groups[]': ['prefix', 'count', 'types'],
  },
  'GET /v1/brains/{slug}/wiki/compile': {
    '': [
      'brain',
      'guide',
      'operations',
      'entries',
      'candidates',
      'remaining',
      'remainingCandidates',
      'remainingCorrections',
      'corrections',
      'map',
      'pages',
      'maxChars',
    ],
    'corrections[]': ['id', 'type', 'title', 'content'],
    'pages[]': ['address', 'title', 'summary', 'type', 'status', 'revision', 'why'],
  },
  'GET /v1/brains/{slug}/wiki/map': {
    '': ['intro', 'groups', 'count'],
    'groups[]': ['type', 'area', 'pages'],
    'groups[].pages[]': ['address', 'title', 'summary', 'tags', 'status'],
  },
  'GET /v1/brains/{slug}/wiki/decisions': {
    'decisions[]': ['address', 'title', 'summary', 'status', 'createdAt', 'updatedAt'],
  },
  'GET /v1/brains/{slug}/wiki/log': {
    '': ['items', 'next', 'total'],
    'items[]': ['id', 'at', 'actorId', 'actorName', 'kind', 'proposalId', 'summary', 'reason', 'pages'],
  },
  'GET /v1/brains/{slug}/pages/{address}': {
    page: [
      'id',
      'address',
      'type',
      'title',
      'summary',
      'body',
      'tags',
      'status',
      'supersededBy',
      'revision',
      'createdAt',
      'updatedAt',
    ],
    links: ['out', 'in'],
    'links.out[]': ['kind', 'address', 'pageId', 'title', 'state'],
    'sources[]': ['title'],
    lastChange: ['revision', 'authorId', 'authorName', 'at'],
    // Review of PR20: the corrections in force about the page («Something wrong here?»).
    'corrections[]': ['id', 'title', 'appliesTo', 'author', 'createdAt'],
  },
  'GET /v1/brains/{slug}/pages/{address} +history': {
    'history[]': [
      'revision',
      'address',
      'title',
      'status',
      'kind',
      'change',
      'restoredFrom',
      'reason',
      'authorId',
      'authorName',
      'createdAt',
    ],
  },
  'GET /v1/brains/{slug}/pages/{address} +compare': {
    a: ['revision', 'title', 'summary', 'body', 'tags', 'sources', 'links', 'authorName', 'createdAt'],
    b: ['revision', 'title', 'summary', 'body', 'tags', 'sources', 'links', 'authorName', 'createdAt'],
  },
  'PATCH /v1/brains/{slug}/pages/{address}': {
    '': ['revised', 'page'],
    'revised[]': ['pageId', 'address', 'revision'],
    page: ['page', 'links', 'sources'],
  },
  'POST /v1/brains/{slug}/wiki/changes': {
    '': ['revised', 'page'],
    'revised[]': ['pageId', 'address', 'revision'],
  },
  // A direct write of which a part waits (spec rsc-brain-trust-valid-keys, A1): the fields it had, and what waits.
  'POST /v1/brains/{slug}/wiki/write': {
    '': ['applied', 'logId', 'undo', 'revised', 'coherence', 'neighbours', 'held', 'proposalId', 'message'],
    'revised[]': ['address', 'revision'],
    'held[]': ['op', 'address', 'reason', 'detail'],
  },
}

type Json = Record<string, unknown>
type Schema = {
  type?: string
  properties?: Record<string, Schema>
  required?: string[]
  items?: Schema
  oneOf?: Schema[]
}

// `where` walks down: "brains[].stats" is the stats of the first brain.
function fieldsAt(body: Json, where: string): Json {
  if (where === '') return body
  let at: Json = body
  for (const part of where.split('.')) {
    const list = part.endsWith('[]')
    const v = at[list ? part.slice(0, -2) : part]
    const one = list ? (v as Json[])[0] : v
    assert.ok(one && typeof one === 'object', `no "${where}" in ${JSON.stringify(body).slice(0, 300)}`)
    at = one as Json
  }
  return at
}

function opOf(paths: Record<string, Record<string, Json>>, path: string, method: string): Json {
  const op = paths[path]?.[method]
  assert.ok(op, `the description has no ${method} ${path}`)
  return op
}

function schemaFor(s: Schema, body: Json): Schema {
  if (!s.oneOf) return s
  const matching = s.oneOf.filter((variant) => variant.required?.every((field) => field in body))
  assert.equal(matching.length, 1, 'the answer must match exactly one documented response variant')
  return matching[0] as Schema
}

function schemaAt(s: Schema, where: string): Schema {
  if (where === '') return s
  let at = s
  for (const part of where.split('.')) {
    const list = part.endsWith('[]')
    const p = at.properties?.[list ? part.slice(0, -2) : part]
    assert.ok(p, `the description has no "${where}"`)
    at = (list ? p.items : p) as Schema
  }
  return at
}

describe('the v1 contract', { skip: skipPg }, () => {
  let w: World
  // An installation whose first-time setup is still to do.
  let fresh: World
  let eric: { id: string; key: string }
  let doc: Json

  before(async () => {
    w = await world({ allWait: true })
    fresh = await world({ fresh: true })
    eric = await w.person('Eric')
  })
  after(async () => {
    await w.close()
    await fresh.close()
  })

  const login = (body: Json, headers: Record<string, string> = WEB) =>
    w.raw('POST', '/v1/auth/login', { headers, body })
  const withPassword = async (name: string, o: { isAdmin?: boolean } = {}) => {
    const p = await w.person(name, o)
    await w.db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [p.id, await hashPassword(PW)])
    const email = String((await w.db.one('SELECT email FROM accounts WHERE id = $1', [p.id]))?.email)
    return { ...p, email }
  }
  // A person whose sign-in asks for the authenticator code; `code()` gives the next unused one.
  const withCode = async (name: string) => {
    const p = await withPassword(name)
    const web = await w.web(p.id)
    const secret = String((await w.callWeb(web, 'POST', '/v1/me/totp')).body.secret)
    await w.callWeb(web, 'POST', '/v1/me/totp/confirm', { code: totpAt(secret, stepOf(w.now)) })
    return {
      ...p,
      code: () => {
        w.advance(30_000)
        return totpAt(secret, stepOf(w.now))
      },
    }
  }

  it('the description is public JSON (OpenAPI 3.1) and needs no key: it holds no data', async () => {
    const r = await w.raw('GET', '/v1/openapi.json')
    assert.equal(r.status, 200, r.text)
    assert.match(r.headers.get('content-type') ?? '', /application\/json/)
    doc = r.body
    assert.equal(doc.openapi, '3.1.0')
    assert.equal((doc.info as Json).title, 'rsc-brain API')
    assert.equal((doc.servers as Json[])[0]?.url, 'http://localhost')
  })

  it('spec learning-memory (T028): the description names what tranche 2 added to bodies, answers and queries', () => {
    const paths = doc.paths as Record<string, Record<string, Json>>
    const body = (p: string, m: string) =>
      JSON.stringify(((opOf(paths, p, m).requestBody as Json)?.content as Json)?.['application/json'] ?? {})
    const reply = (p: string, m: string) => JSON.stringify(opOf(paths, p, m).responses)
    const queries = (p: string, m: string) =>
      ((opOf(paths, p, m).parameters as Json[]) ?? []).filter((x) => x.in === 'query').map((x) => x.name)
    assert.match(body('/v1/brains/{slug}/entries', 'post'), /"used"/)
    assert.match(reply('/v1/brains/{slug}/entries', 'post'), /"used"/)
    for (const k of ['learnings', 'used', 'misleading'])
      assert.match(body('/v1/sessions/{id}/summary', 'post'), new RegExp(`"${k}"`))
    assert.match(reply('/v1/sessions/{id}/summary', 'post'), /"closed"/)
    assert.match(body('/v1/brains/{slug}/sessions', 'post'), /"work"/)
    for (const k of ['run', 'work']) assert.match(body('/v1/keys/short', 'post'), new RegExp(`"${k}"`))
    assert.match(reply('/v1/entries/{id}', 'get'), /"usedDeclared"/)
    assert.match(reply('/v1/brains/{slug}/trail', 'get'), /"items"/)
    for (const [p, m] of [
      ['/v1/brains/{slug}/context', 'get'],
      ['/v1/entries/{id}', 'get'],
      ['/v1/brains/{slug}/pages/{address}', 'get'],
    ] as const)
      assert.ok(queries(p, m).includes('session'), `${p}: session`)
  })

  it('CA18: the operations of v1 are exactly the pinned ones, and the description covers every route', async () => {
    const paths = doc.paths as Record<string, Record<string, Json>>
    const described = Object.entries(paths)
      .flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${p}`))
      .sort()
    assert.deepEqual(described, [...V1].sort())
    const routed = ROUTES.filter((r) => r.path.startsWith('/v1/'))
      .map((r) => `${r.method} ${r.path.replace(/[:*](\w+)/g, '{$1}')}`)
      .concat('GET /v1/health')
      .sort()
    assert.deepEqual(routed, [...V1].sort())
    for (const [p, ops] of Object.entries(paths)) {
      for (const [m, op] of Object.entries(ops)) {
        const where = `${m.toUpperCase()} ${p}`
        assert.ok(op.operationId && op.summary, `${where}: operationId and summary`)
        assert.ok((op.responses as Json).default, `${where}: the error answer`)
        const params = ((op.parameters as Json[]) ?? []).filter((x) => x.in === 'path').map((x) => x.name)
        assert.deepEqual(
          params,
          [...p.matchAll(/\{(\w+)\}/g)].map((x) => x[1]),
          `${where}: path parameters`,
        )
      }
    }
    // Keys are required except where nobody has one yet.
    const open = (p: string, m: string) => opOf(paths, p, m).security
    assert.deepEqual(open('/v1/openapi.json', 'get'), [])
    assert.deepEqual(open('/v1/auth/login', 'post'), [])
    assert.deepEqual(open('/v1/branding', 'get'), [])
    assert.deepEqual(open('/v1/branding/logo', 'get'), [])
    assert.equal(open('/v1/brains', 'get'), undefined)
    assert.deepEqual(doc.security, [{ bearer: [] }])
  })

  // A brain with a proposal that waits, and a page with something to fix that is protected.
  const cleanup = async (): Promise<Record<string, Json>> => {
    const at = '/v1/brains/blocked'
    const web = await w.web(eric.id)
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'blocked', purpose: 'Pinned.' })
    for (const address of ['law', 'sick']) {
      await w.callWeb(web, 'POST', `${at}/wiki/changes`, {
        op: 'create',
        address,
        type: 'topic',
        title: address,
        summary: 'It.',
        body: 'See [[nowhere]].',
        sources: [{ url: 'https://example.com' }],
        reason: 'So.',
      })
      await w.callWeb(web, 'PUT', `${at}/protection/${address}`, { protected: true })
    }
    const ops = [{ op: 'edit', address: 'law', baseRevision: 1, body: 'No.', reason: 'So.' }]
    await w.call(eric.key, 'POST', `${at}/proposals`, { title: 'Law', ops })
    const listed = (await w.call(eric.key, 'GET', `${at}/cleanup`)).body
    const body = { list: (listed.list as Json).id, items: 'all', words: 'clean it all' }
    const opened = (await w.call(eric.key, 'POST', `${at}/cleanup`, body)).body
    return { 'GET /v1/brains/{slug}/cleanup': listed, 'POST /v1/brains/{slug}/cleanup': opened }
  }

  it('CA18: the main answers keep their fields, and the description documents them', async () => {
    const brain = await w.call(eric.key, 'POST', '/v1/brains', { slug: 'contract', purpose: 'Pinned.' })
    const session = await w.call(eric.key, 'POST', '/v1/brains/contract/sessions', { purpose: 'pin' })
    const saved = await w.call(eric.key, 'POST', '/v1/brains/contract/entries', {
      type: 'decision',
      title: 'Retention first',
      content: 'We measure retention before anything else.',
    })
    const entryId = (saved.body.receipt as Json).entryId as string
    const proposed = await w.call(eric.key, 'POST', '/v1/brains/contract/proposals', {
      title: 'Retention',
      reason: 'The journal says so.',
      ops: [
        {
          op: 'create',
          address: 'growth/retention',
          type: 'topic',
          title: 'Retention',
          summary: 'Retention first.',
          body: 'We measure retention before anything else.',
          sources: [{ entryId }],
          reason: 'One decision.',
        },
      ],
    })
    assert.equal(proposed.status, 201, proposed.text)
    await w.db.query(
      `INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary, pages)
       SELECT 'wlg_pinned', id, $1, $2, 'write', 'x', '{growth/retention}' FROM brains WHERE slug = 'contract'`,
      [w.now, eric.id],
    )
    const answers: Record<string, Json> = {
      'GET /v1/me': (await w.call(eric.key, 'GET', '/v1/me')).body,
      'POST /v1/brains': brain.body,
      'GET /v1/brains': (await w.call(eric.key, 'GET', '/v1/brains')).body,
      'GET /v1/home': (await w.call(eric.key, 'GET', '/v1/home')).body,
      'GET /v1/brains/{slug}': (await w.call(eric.key, 'GET', '/v1/brains/contract')).body,
      'GET /v1/brains/{slug}/overview': (await w.call(eric.key, 'GET', '/v1/brains/contract/overview')).body,
      'GET /v1/brains/{slug}/charts': (await w.call(eric.key, 'GET', '/v1/brains/contract/charts')).body,
      'GET /v1/brains/{slug}/pulse': (await w.call(eric.key, 'GET', '/v1/brains/contract/pulse')).body,
      'GET /v1/brains/{slug}/pulse/areas': (await w.call(eric.key, 'GET', '/v1/brains/contract/pulse/areas'))
        .body,
      'POST /v1/brains/{slug}/sessions': session.body,
      'POST /v1/brains/{slug}/entries': saved.body,
      'GET /v1/entries/{id}': (await w.call(eric.key, 'GET', `/v1/entries/${entryId}`)).body,
      'GET /v1/search': (await w.call(eric.key, 'GET', '/v1/search?q=retention')).body,
      'GET /v1/brains/{slug}/context': (await w.call(eric.key, 'GET', '/v1/brains/contract/context')).body,
      'GET /v1/brains/{slug}/wiki/health': (await w.call(eric.key, 'GET', '/v1/brains/contract/wiki/health'))
        .body,
      'GET /v1/brains/{slug}/proposals': (await w.call(eric.key, 'GET', '/v1/brains/contract/proposals'))
        .body,
      'GET /v1/brains/{slug}/trail': (await w.call(eric.key, 'GET', '/v1/brains/contract/trail?ref=x')).body,
      'GET /v1/connect': (await w.call(eric.key, 'GET', '/v1/connect')).body,
      'GET /v1/me/sessions': (await w.call(eric.key, 'GET', '/v1/me/sessions')).body,
      'GET /v1/branding': (await w.call(null, 'GET', '/v1/branding')).body,
      'GET /v1/health': (await w.call(null, 'GET', '/v1/health')).body,
      ...(await doors()),
      ...(await people()),
      ...(await service()),
      ...(await wiki(entryId)),
      ...(await journal()),
      ...(await inbox(entryId)),
      ...(await profile()),
      ...(await copies()),
      ...(await updateAnswers()),
      ...(await cleanup()),
    }
    const paths = doc.paths as Record<string, Record<string, Json>>
    for (const [op, shape] of Object.entries(SHAPES)) {
      const [method, path] = op.split(' ') as [string, string]
      const body = answers[op] as Json
      assert.equal(body.error, undefined, `${op}: ${JSON.stringify(body.error)}`)
      const responses = opOf(paths, path, method.toLowerCase()).responses as Json
      const ok = (responses['200'] ?? responses['201'] ?? responses['202']) as Json
      const schema = ((ok.content as Json)['application/json'] as Json).schema as Schema
      if (op === 'GET /v1/proposals/{id}/review') {
        const id = (proposed.body.proposal as Json).id
        const chunked = await w.callWeb(await w.web(eric.id), 'GET', `/v1/proposals/${id}/review?offset=0`)
        assert.equal(chunked.status, 200, chunked.text)
        const variant = schemaFor(schema, chunked.body)
        for (const field of ['reviewChunk', 'howToProceed']) assert.ok(variant.required?.includes(field))
        const part = fieldsAt(chunked.body, 'reviewChunk')
        const described = schemaAt(variant, 'reviewChunk')
        for (const field of ['text', 'offset', 'next', 'total', 'snapshot']) {
          assert.ok(field in part)
          assert.ok(described.required?.includes(field), `reviewChunk must document ${field}`)
        }
      }
      for (const [where, fields] of Object.entries(shape)) {
        const got = fieldsAt(body, where)
        for (const f of fields) assert.ok(f in got, `${op}: "${where || 'body'}" lost "${f}"`)
        const described = schemaAt(schemaFor(schema, body), where)
        for (const f of fields) {
          assert.ok(described.required?.includes(f), `${op}: the description does not pin "${where}.${f}"`)
        }
      }
    }
  })

  // The copies from the web (B7 PR30), on an installation of their own: restoring ends every key of it.
  async function copies(): Promise<Record<string, Json>> {
    const out: Record<string, Json> = {}
    const dir = await mkdtemp(join(tmpdir(), 'brain-contract-copies-'))
    const o = await world({ backups: dir })
    try {
      const a = await o.person('Ada', { isAdmin: true })
      await o.db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [a.id, await hashPassword(PW)])
      const web = await o.web(a.id)
      const made = await o.callWeb(web, 'POST', '/v1/admin/backups', {})
      assert.equal(made.status, 202, made.text)
      out['POST /v1/admin/backups'] = made.body
      let list = await o.callWeb(web, 'GET', '/v1/admin/backups')
      for (let i = 0; list.body.running && i < 200; i++) {
        await new Promise((r) => setTimeout(r, 25))
        list = await o.callWeb(web, 'GET', '/v1/admin/backups')
      }
      out['GET /v1/admin/backups'] = list.body
      const id = String(made.body.id)
      out['GET /v1/admin/backups/{id}/impact'] = (
        await o.callWeb(web, 'GET', `/v1/admin/backups/${id}/impact`)
      ).body
      out['POST /v1/admin/installation-key'] = (
        await o.callWeb(web, 'POST', '/v1/admin/installation-key', { password: PW })
      ).body
      o.advance(2000)
      const restored = await o.callWeb(web, 'POST', `/v1/admin/backups/${id}/restore`, {
        confirm: 'Test',
        password: PW,
      })
      assert.equal(restored.status, 200, restored.text)
      out['POST /v1/admin/backups/{id}/restore'] = restored.body
      return out
    } finally {
      await o.close()
      await rm(dir, { recursive: true, force: true })
    }
  }

  // The refusals of the copies from the web that need a folder of copies (B7 PR30).
  async function copyRefusals(): Promise<Array<[string, Call]>> {
    const dir = await mkdtemp(join(tmpdir(), 'brain-contract-refusals-'))
    const o = await world({ backups: dir })
    try {
      const a = await o.person('Ada', { isAdmin: true })
      await o.db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [a.id, await hashPassword(PW)])
      const web = await o.web(a.id)
      const got: Array<[string, Call]> = []
      const first = await o.callWeb(web, 'POST', '/v1/admin/backups', {})
      got.push(['backup_running', await o.callWeb(web, 'POST', '/v1/admin/backups', {})])
      for (let i = 0; i < 200; i++) {
        if (!(await o.callWeb(web, 'GET', '/v1/admin/backups')).body.running) break
        await new Promise((r) => setTimeout(r, 25))
      }
      const id = String(first.body.id)
      got.push([
        'confirm_mismatch',
        await o.callWeb(web, 'POST', `/v1/admin/backups/${id}/restore`, { confirm: 'Nope', password: PW }),
      ])
      o.advance(2000)
      const old = await backup.create(o.db, {
        dir,
        secret: 'an-older-installation-key-of-32-characters',
        reason: 'manual',
        clock: o.clock,
      })
      got.push([
        'wrong_key',
        await o.callWeb(web, 'POST', `/v1/admin/backups/${old.id}/restore`, {
          confirm: 'Test',
          password: PW,
        }),
      ])
      return got
    } finally {
      await o.close()
      await rm(dir, { recursive: true, force: true })
    }
  }

  // The answers of updating from the web (rsc-updates B3): a request, and a retry after a failure.
  async function updateAnswers(): Promise<Record<string, Json>> {
    const dir = await mkdtemp(join(tmpdir(), 'brain-contract-update-ok-'))
    const request = join(dir, 'request')
    const report = join(dir, 'report')
    await mkdir(request)
    await mkdir(report)
    const o = await world({
      releases: {
        state: () => ({
          installed: `v${VERSION}`,
          latest: 'v9.9.9',
          notes: '',
          checkedAt: '2026-10-29T09:00:00.000Z',
          error: null,
          lastAttemptAt: '2026-10-29T09:00:00.000Z',
        }),
        check: async () => {},
        start: () => {},
        stop: () => {},
      },
      update: { request, report },
    })
    try {
      const a = await o.person('Ada', { isAdmin: true })
      await o.db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [a.id, await hashPassword(PW)])
      const web = await o.web(a.id)
      const says = (extra: Record<string, unknown>) =>
        writeFile(
          join(report, 'updater.json'),
          JSON.stringify({ enabled: true, beatAt: o.now.toISOString(), attempts: {}, ...extra }),
        )
      const out: Record<string, Json> = {}
      await says({})
      const ask = await o.callWeb(web, 'POST', '/v1/admin/update', { password: PW })
      assert.equal(ask.status, 202, ask.text)
      out['POST /v1/admin/update'] = ask.body
      await rm(join(request, 'request'))
      await says({
        attempts: {
          'v9.9.9': {
            failedAt: '2026-10-29T09:30:00.000Z',
            reason: 'x',
            retries: 1,
            retryFrom: '2026-10-29T09:45:00.000Z',
          },
        },
      })
      const again = await o.callWeb(web, 'POST', '/v1/admin/update/retry', { password: PW })
      assert.equal(again.status, 202, again.text)
      out['POST /v1/admin/update/retry'] = again.body
      return out
    } finally {
      await o.close()
      await rm(dir, { recursive: true, force: true })
    }
  }

  // The refusals of updating from the web (rsc-updates B3): each needs the updater's report or the folder of its marks.
  async function updateRefusals(): Promise<Array<[string, Call]>> {
    const dir = await mkdtemp(join(tmpdir(), 'brain-contract-update-'))
    const request = join(dir, 'request')
    const report = join(dir, 'report')
    await mkdir(request)
    await mkdir(report)
    const latest = {
      installed: `v${VERSION}`,
      latest: 'v9.9.9',
      notes: '',
      checkedAt: '2026-10-29T09:00:00.000Z',
      error: null,
      lastAttemptAt: '2026-10-29T09:00:00.000Z',
    }
    const releases = (l: string) => ({
      state: () => ({ ...latest, latest: l }),
      check: async () => {},
      start: () => {},
      stop: () => {},
    })
    const got: Array<[string, Call]> = []
    const asked = async (o: World, path: string, web: string) =>
      o.callWeb(web, 'POST', path, { password: PW })
    const admin = async (o: World) => {
      const a = await o.person('Ada', { isAdmin: true })
      await o.db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [a.id, await hashPassword(PW)])
      return o.web(a.id)
    }
    const says = async (o: World, extra: Record<string, unknown> = {}) =>
      writeFile(
        join(report, 'updater.json'),
        JSON.stringify({ enabled: true, beatAt: o.now.toISOString(), attempts: {}, ...extra }),
      )
    const failed = (retries: number, retryFrom: string | null) => ({
      attempts: { 'v9.9.9': { failedAt: '2026-10-29T09:30:00.000Z', reason: 'x', retries, retryFrom } },
    })
    const o = await world({ releases: releases('v9.9.9'), update: { request, report } })
    try {
      const web = await admin(o)
      got.push(['updates_off', await asked(o, '/v1/admin/update', web)])
      await says(o)
      const ok = await asked(o, '/v1/admin/update', web)
      assert.equal(ok.status, 202, ok.text)
      got.push(['update_running', await asked(o, '/v1/admin/update', web)])
      await rm(join(request, 'request'))
      await says(o, failed(0, '2026-10-29T11:00:00.000Z'))
      got.push(['update_failed', await asked(o, '/v1/admin/update', web)])
      got.push(['retry_later', await asked(o, '/v1/admin/update/retry', web)])
      await says(o, failed(3, null))
      got.push(['retry_limit', await asked(o, '/v1/admin/update/retry', web)])
      await says(o)
      got.push(['nothing_to_retry', await asked(o, '/v1/admin/update/retry', web)])
      await says(o, {
        rollbackFailed: { from: '0.1.0', to: '9.9.9', copy: 'c.rscb', restore: 'sh rsc-brain.sh restore' },
      })
      got.push(['rollback_failed', await asked(o, '/v1/admin/update', web)])
    } finally {
      await o.close()
    }
    const same = await world({ releases: releases(`v${VERSION}`), update: { request, report } })
    try {
      await says(same)
      got.push(['nothing_to_update', await asked(same, '/v1/admin/update', await admin(same))])
    } finally {
      await same.close()
    }
    const gone = await world({
      releases: releases('v9.9.9'),
      update: { request: join(dir, 'nowhere'), report },
    })
    try {
      await says(gone)
      got.push(['update_not_started', await asked(gone, '/v1/admin/update', await admin(gone))])
    } finally {
      await gone.close()
    }
    const comp = await world({
      releases: releases('v9.9.9'),
      update: { request, report },
      companion: {
        token: 'c'.repeat(40),
        network: '172.30.0.0/24',
        gateway: null,
        factoryUrl: 'https://factory.example.test',
        publicUrl: null,
      },
    })
    try {
      got.push(['companion', await asked(comp, '/v1/admin/update', await admin(comp))])
    } finally {
      await comp.close()
      await rm(dir, { recursive: true, force: true })
    }
    return got
  }

  // The real answers of the screens before a session, in the order a person meets them.
  async function doors(): Promise<Record<string, Json>> {
    const out: Record<string, Json> = {}
    const setupBody = {
      name: 'Contract',
      publicUrl: 'http://localhost',
      admin: { name: 'Ada', email: 'ada@example.com', password: PW },
    }
    out['GET /v1/setup'] = (await fresh.raw('GET', '/v1/setup?publicUrl=http%3A%2F%2Flocalhost')).body
    const setup = await fresh.raw('POST', '/v1/setup', { headers: WEB, body: setupBody })
    assert.equal(setup.status, 201, setup.text)
    out['POST /v1/setup'] = setup.body
    // The step «Installation key» of the wizard, with the session the setup gave.
    const setupSession = /rscb_session=([^;]+)/.exec(setup.headers.get('set-cookie') ?? '')?.[1] ?? ''
    const key = await fresh.callWeb(setupSession, 'POST', '/v1/setup/key', {})
    assert.equal(key.status, 200, key.text)
    out['POST /v1/setup/key'] = key.body
    const lou = await withPassword('Lou')
    const signedIn = await login({ email: lou.email, password: PW })
    assert.equal(signedIn.status, 200, signedIn.text)
    out['POST /v1/auth/login'] = signedIn.body
    const mo = await withCode('Mo')
    const asked = await login({ email: mo.email, password: PW })
    assert.equal(asked.body.error?.code, 'code_required', asked.text)
    const coded = await login({ email: mo.email, password: PW, code: mo.code() })
    assert.equal(coded.status, 200, coded.text)
    out['POST /v1/auth/login +code'] = coded.body
    const session = /rscb_session=([^;]+)/.exec(signedIn.headers.get('set-cookie') ?? '')?.[1] ?? ''
    out['POST /v1/auth/logout'] = (await w.callWeb(session, 'POST', '/v1/auth/logout', {})).body
    const admin = await withPassword('Admin', { isAdmin: true })
    const adminWeb = await w.web(admin.id)
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'doors', purpose: 'Where Iris lands.' })
    await w.call(eric.key, 'POST', '/v1/brains/doors/members', { account: admin.id, role: 'curator' })
    const invited = await w.callWeb(adminWeb, 'POST', '/v1/invitations', {
      emails: ['iris@example.com'],
      brains: [{ slug: 'doors', role: 'reader' }],
    })
    assert.equal(invited.status, 201, invited.text)
    const invite = tokenOf((invited.body.invitations as Json[])[0]?.link)
    out['POST /v1/invitations/look'] = (
      await w.raw('POST', '/v1/invitations/look', { body: { token: invite } })
    ).body
    out['POST /v1/invitations/accept'] = (
      await w.raw('POST', '/v1/invitations/accept', {
        headers: WEB,
        body: { token: invite, name: 'Iris', password: PW },
      })
    ).body
    const asking = await w.raw('POST', '/v1/auth/reset', { body: { email: lou.email } })
    assert.equal(asking.status, 202, asking.text)
    out['POST /v1/auth/reset'] = asking.body
    const link = await w.callWeb(adminWeb, 'POST', `/v1/admin/accounts/${lou.id}/reset-link`)
    out['POST /v1/auth/reset/look'] = (
      await w.raw('POST', '/v1/auth/reset/look', { body: { token: tokenOf(link.body.link) } })
    ).body
    out['POST /v1/auth/reset/confirm'] = (
      await w.raw('POST', '/v1/auth/reset/confirm', {
        body: { token: tokenOf(link.body.link), password: 'another long passphrase' },
      })
    ).body
    return out
  }

  // The profile of a person in the web (PR24): tokens, connected apps, notices, the second factor, a new
  // password and signing out everywhere.
  async function profile(): Promise<Record<string, Json>> {
    const out: Record<string, Json> = {}
    const pat = await withPassword('Pat')
    await w.member('contract', pat.id, 'curator')
    const web = await w.web(pat.id)
    const made = await w.callWeb(web, 'POST', '/v1/me/tokens', {
      name: 'Laptop',
      perm: 'read',
      allBrains: true,
    })
    assert.equal(made.status, 201, made.text)
    const contract = await w.db.one<{ id: string }>("SELECT id FROM brains WHERE slug = 'contract'")
    await w.app(pat.id, [String(contract?.id)])
    out['GET /v1/me/tokens'] = (await w.callWeb(web, 'GET', '/v1/me/tokens')).body
    out['GET /v1/me/apps'] = (await w.callWeb(web, 'GET', '/v1/me/apps')).body
    const appId = String(((out['GET /v1/me/apps'].apps as Json[])[0] as Json).id)
    out['DELETE /v1/me/apps/{id}'] = (await w.callWeb(web, 'DELETE', `/v1/me/apps/${appId}`)).body
    const tokenId = String((made.body.token as Json).id)
    out['DELETE /v1/me/tokens/{id}'] = (await w.callWeb(web, 'DELETE', `/v1/me/tokens/${tokenId}`)).body
    out['PUT /v1/brains/{slug}/notify'] = (
      await w.callWeb(web, 'PUT', '/v1/brains/contract/notify', { notifyProposals: true })
    ).body
    const started = await w.callWeb(web, 'POST', '/v1/me/totp')
    out['POST /v1/me/totp'] = started.body
    const seed = String(started.body.secret)
    out['POST /v1/me/totp/confirm'] = (
      await w.callWeb(web, 'POST', '/v1/me/totp/confirm', { code: totpAt(seed, stepOf(w.now)) })
    ).body
    w.advance(30_000)
    out['DELETE /v1/me/totp'] = (
      await w.callWeb(web, 'DELETE', '/v1/me/totp', { code: totpAt(seed, stepOf(w.now)) })
    ).body
    const changed = await w.callWeb(web, 'POST', '/v1/me/password', {
      current: PW,
      next: 'a newer passphrase',
    })
    assert.deepEqual([changed.status, changed.text], [204, ''])
    out['PUT /v1/me/name'] = (await w.callWeb(web, 'PUT', '/v1/me/name', { name: 'Contract' })).body
    out['POST /v1/me/email'] = (
      await w.callWeb(web, 'POST', '/v1/me/email', {
        current: 'a newer passphrase',
        email: 'contract.new@example.com',
      })
    ).body
    const [boss, own] = [
      await withPassword('Emailer', { isAdmin: true }),
      { email: 'contract.new@example.com' },
    ]
    const bossWeb = await w.web(boss.id)
    const sent = await w.callWeb(bossWeb, 'POST', '/v1/invitations', {
      emails: [own.email],
      brains: [{ slug: 'doors', role: 'reader' }],
    })
    const token = tokenOf((sent.body.invitations as Json[])[0]?.link)
    out['POST /v1/invitations/join'] = (await w.callWeb(web, 'POST', '/v1/invitations/join', { token })).body
    await w.callWeb(web, 'POST', '/v1/me/email', {
      current: 'a newer passphrase',
      email: 'other@example.com',
    })
    const other = { email: 'other@example.com' }
    out['POST /v1/admin/accounts/{id}/email/free'] = (
      await w.callWeb(bossWeb, 'POST', `/v1/admin/accounts/${pat.id}/email/free`, other)
    ).body
    // The one they had confirmed: accepting an invitation did not put another in its place.
    const freed = out['POST /v1/admin/accounts/{id}/email/free'] as { account: { email: string } }
    const back = { email: freed.account.email }
    out['POST /v1/admin/accounts/{id}/email/allow'] = (
      await w.callWeb(bossWeb, 'POST', `/v1/admin/accounts/${pat.id}/email/allow`, other)
    ).body
    out['POST /v1/admin/accounts/{id}/email/confirm'] = (
      await w.callWeb(bossWeb, 'POST', `/v1/admin/accounts/${pat.id}/email/confirm`, back)
    ).body
    out['POST /v1/me/revoke-all'] = (await w.callWeb(web, 'POST', '/v1/me/revoke-all', {})).body
    out['POST /v1/auth/logout-everywhere'] = (
      await w.callWeb(web, 'POST', '/v1/auth/logout-everywhere', {})
    ).body
    return out
  }

  // The administration invites and makes reset links from the web (PR18).
  // A service account working for people (F1-PR2): what it asks with its main key.
  async function service(): Promise<Record<string, Json>> {
    const out: Record<string, Json> = {}
    const svc = await w.service('Contract service', { canInvite: true })
    await w.member('contract', svc.id, 'contributor')
    const ericEmail = String((await w.db.one('SELECT email FROM accounts WHERE id = $1', [eric.id]))?.email)
    const access = await w.call(svc.key, 'POST', '/v1/access', { person: ericEmail, brains: ['contract'] })
    assert.equal(access.status, 200, access.text)
    out['POST /v1/access'] = access.body
    const own = await w.call(svc.key, 'POST', '/v1/brains', { slug: 'contract-svc', firstCurator: ericEmail })
    assert.equal(own.status, 201, own.text)
    const invited = await w.call(svc.key, 'POST', '/v1/brains/contract-svc/invitations', {
      people: [{ email: 'svc-invited@example.com', role: 'reader' }],
    })
    assert.equal(invited.status, 201, invited.text)
    out['POST /v1/brains/{slug}/invitations'] = invited.body
    // A service that may invite says so in who it is (rsc-factory warns when it may not).
    const me = await w.call(svc.key, 'GET', '/v1/me')
    assert.equal((me.body.account as Json).canInvite, true, me.text)
    return out
  }

  async function people(): Promise<Record<string, Json>> {
    const out: Record<string, Json> = {}
    const admin = await withPassword('Admina', { isAdmin: true })
    const web = await w.web(admin.id)
    const made = await w.callWeb(web, 'POST', '/v1/invitations', {
      emails: ['people-contract@example.com'],
      brains: [{ slug: 'contract', role: 'reader' }],
    })
    assert.equal(made.status, 201, made.text)
    out['POST /v1/invitations'] = made.body
    out['GET /v1/invitations'] = (await w.callWeb(web, 'GET', '/v1/invitations')).body
    const id = String((made.body.invitations as Json[])[0]?.id)
    out['POST /v1/invitations/{id}/resend'] = (
      await w.callWeb(web, 'POST', `/v1/invitations/${id}/resend`)
    ).body
    out['DELETE /v1/invitations/{id}'] = (await w.callWeb(web, 'DELETE', `/v1/invitations/${id}`)).body
    out['GET /v1/people'] = (await w.callWeb(web, 'GET', '/v1/people')).body
    out['GET /v1/admin/accounts'] = (await w.callWeb(web, 'GET', '/v1/admin/accounts')).body
    const link = await w.callWeb(web, 'POST', `/v1/admin/accounts/${eric.id}/reset-link`)
    assert.equal(link.status, 201, link.text)
    out['POST /v1/admin/accounts/{id}/reset-link'] = link.body
    out['GET /v1/admin/brains'] = (await w.callWeb(web, 'GET', '/v1/admin/brains')).body
    const service = await w.callWeb(web, 'POST', '/v1/admin/services', {
      name: 'Contract runner',
      brains: [{ slug: 'contract', role: 'contributor' }],
    })
    assert.equal(service.status, 201, service.text)
    out['POST /v1/admin/services'] = service.body
    const sid = String((service.body.account as Json).id)
    const rotated = await w.callWeb(web, 'POST', `/v1/admin/services/${sid}/keys`, { name: 'next' })
    assert.equal(rotated.status, 201, rotated.text)
    out['POST /v1/admin/services/{id}/keys'] = rotated.body
    out['GET /v1/admin/accounts/{id}/keys'] = (
      await w.callWeb(web, 'GET', `/v1/admin/accounts/${sid}/keys`)
    ).body
    const settings = await w.callWeb(web, 'GET', '/v1/admin/settings')
    out['GET /v1/admin/settings'] = settings.body
    out['PUT /v1/admin/settings'] = (
      await w.callWeb(web, 'PUT', '/v1/admin/settings', { base: { rateLimit: settings.body.rateLimit } })
    ).body
    await w.callWeb(web, 'PUT', '/v1/admin/mail', {
      host: 'smtp.example.com',
      fromAddress: 'brain@example.com',
      password: 'contract-pass',
    })
    out['GET /v1/admin/accounts/{id}/to-check'] = (
      await w.callWeb(web, 'GET', `/v1/admin/accounts/${admin.id}/to-check`)
    ).body
    out['GET /v1/admin/mail'] = (await w.callWeb(web, 'GET', '/v1/admin/mail')).body
    out['GET /v1/admin/meaning'] = (await w.callWeb(web, 'GET', '/v1/admin/meaning')).body
    out['GET /v1/admin/system'] = (await w.callWeb(web, 'GET', '/v1/admin/system')).body
    const logo = await w.callWeb(web, 'PUT', '/v1/admin/branding/logo', {
      contentType: 'image/png',
      data: png(8, 8).toString('base64'),
    })
    assert.equal(logo.status, 200, logo.text)
    out['PUT /v1/admin/branding/logo'] = logo.body
    await w.callWeb(web, 'DELETE', '/v1/admin/branding/logo')
    const ericWeb = await w.web(eric.id)
    const read = await w.callWeb(ericWeb, 'GET', '/v1/brains/contract/wiki/settings')
    out['GET /v1/brains/{slug}/wiki/settings'] = read.body
    out['PUT /v1/brains/{slug}/wiki/settings'] = (
      await w.callWeb(ericWeb, 'PUT', '/v1/brains/contract/wiki/settings', {
        usageNote: 'Contract note.',
        base: { usageNote: read.body.usageNote },
      })
    ).body
    return out
  }

  // A token of a curator that may write to the wiki of a brain.
  async function wikiKey(web: string, slug: string): Promise<string> {
    const r = await w.callWeb(web, 'POST', '/v1/me/tokens', {
      name: 'Writer',
      perm: 'write',
      brains: [slug],
      wikiWrite: [slug],
      days: 30,
    })
    assert.ok(r.status < 300, r.text)
    return (r.body.token as { secret: string }).secret
  }

  // The wiki as the web reads and edits it (PR19): two pages, a link, an edit by hand.
  async function wiki(entryId: string): Promise<Record<string, Json>> {
    const out: Record<string, Json> = {}
    const web = await w.web(eric.id)
    const changed = await w.callWeb(web, 'POST', '/v1/brains/contract/wiki/changes', {
      op: 'create',
      address: 'growth/intros',
      type: 'decision',
      title: 'Intros',
      summary: 'Short intros.',
      body: 'Keep them short. See [[growth/retention]].',
      tags: ['q4'],
      sources: [{ entryId }],
      reason: 'From the journal.',
    })
    assert.equal(changed.status, 201, changed.text)
    out['POST /v1/brains/{slug}/wiki/changes'] = changed.body
    const edited = await w.callWeb(web, 'PATCH', '/v1/brains/contract/pages/growth/intros', {
      baseRevision: 1,
      body: 'Keep them under ten seconds. See [[growth/retention]].',
    })
    assert.equal(edited.status, 200, edited.text)
    out['PATCH /v1/brains/{slug}/pages/{address}'] = edited.body
    const corrected = await w.callWeb(web, 'POST', '/v1/brains/contract/corrections', {
      title: 'Ten seconds at most',
      content: 'Cut every intro to ten seconds.',
      page: 'growth/intros',
    })
    assert.equal(corrected.status, 201, corrected.text)
    // Only the correction above makes a part of it wait.
    const waits = w.allWait
    w.allWait = false
    const written = await w.call(await wikiKey(web, 'contract'), 'POST', '/v1/brains/contract/wiki/write', {
      title: 'Longer intros',
      ops: [
        { op: 'edit', address: 'growth/intros', baseRevision: 2, body: 'Make them long.', reason: 'x' },
        {
          op: 'create',
          address: 'growth/outros',
          type: 'topic',
          title: 'Outros',
          summary: 'The end.',
          body: 'See [[growth/retention]].',
          sources: [{ entryId }],
          reason: 'From the journal.',
        },
      ],
    })
    w.allWait = waits
    assert.equal(written.status, 201, written.text)
    out['POST /v1/brains/{slug}/wiki/write'] = written.body
    // A page of another group that mentions intros: the graph of one group names the groups it links with.
    const other = await w.callWeb(web, 'POST', '/v1/brains/contract/wiki/changes', {
      op: 'create',
      address: 'audience/hooks',
      type: 'topic',
      title: 'Hooks',
      summary: 'The first seconds.',
      body: 'Pairs with [[growth/intros]].',
      tags: [],
      sources: [],
      reason: 'From the journal.',
    })
    assert.equal(other.status, 201, other.text)
    const get = async (path: string) => (await w.call(eric.key, 'GET', `/v1/brains/contract${path}`)).body
    out['GET /v1/brains/{slug}/wiki/pages'] = await get('/wiki/pages')
    out['GET /v1/brains/{slug}/wiki/graph'] = await get('/wiki/graph')
    out['GET /v1/brains/{slug}/wiki/graph +prefix'] = await get('/wiki/graph?prefix=growth')
    out['GET /v1/brains/{slug}/wiki/compile'] = await get('/wiki/compile')
    out['GET /v1/brains/{slug}/wiki/map'] = await get('/wiki/map')
    out['GET /v1/brains/{slug}/wiki/decisions'] = await get('/wiki/decisions')
    out['GET /v1/brains/{slug}/wiki/log'] = await get('/wiki/log')
    out['GET /v1/brains/{slug}/pages/{address}'] = await get('/pages/growth/intros')
    out['GET /v1/brains/{slug}/pages/{address} +history'] = await get('/pages/growth/intros?history=1')
    out['GET /v1/brains/{slug}/pages/{address} +compare'] = await get('/pages/growth/intros?compare=1,2')
    return out
  }

  // The journal as the web works it (PR20): sessions, one session, entries, an entry with its relations
  // and history, a person's correction, the curator's actions, a contradiction and the curator's lists.
  async function journal(): Promise<Record<string, Json>> {
    const out: Record<string, Json> = {}
    const web = await w.web(eric.id)
    const save = async (title: string, content: string) =>
      String(
        (
          (
            await w.call(eric.key, 'POST', '/v1/brains/contract/entries', {
              type: 'learning',
              title,
              content,
            })
          ).body.receipt as Json
        ).entryId,
      )
    const a = await save('Thirty seconds', 'Intros of thirty seconds.')
    const b = await save('Ten seconds', 'Intros of ten seconds.')
    const get = async (path: string) => (await w.call(eric.key, 'GET', path)).body
    const sessions = await get('/v1/brains/contract/sessions')
    out['GET /v1/brains/{slug}/sessions'] = sessions
    out['GET /v1/brains/{slug}/members'] = await get('/v1/brains/contract/members')
    const sessionId = String(((sessions.items as Json[])[0] as Json).id)
    out['GET /v1/sessions/{id}'] = await get(`/v1/sessions/${sessionId}`)
    out['GET /v1/brains/{slug}/entries'] = await get(`/v1/brains/contract/entries?session=${sessionId}`)
    const related = await w.callWeb(web, 'POST', '/v1/brains/contract/relations', {
      from: b,
      to: a,
      kind: 'contradicts',
      reason: 'Different numbers.',
    })
    assert.equal(related.status, 201, related.text)
    out['POST /v1/brains/{slug}/relations'] = related.body
    out['GET /v1/brains/{slug}/conflicts'] = await get('/v1/brains/contract/conflicts')
    out['GET /v1/entries/{id}'] = await get(`/v1/entries/${a}`)
    const edited = await w.callWeb(web, 'PATCH', `/v1/entries/${a}`, {
      baseRevision: 1,
      content: 'Thirty, tested.',
    })
    assert.equal(edited.status, 200, edited.text)
    out['PATCH /v1/entries/{id}'] = edited.body
    out['GET /v1/entries/{id} +history'] = await get(`/v1/entries/${a}?history=1`)
    const corrected = await w.callWeb(web, 'POST', '/v1/brains/contract/corrections', {
      title: 'Ten is right',
      content: 'Ten seconds, every time.',
      entry: a,
    })
    assert.equal(corrected.status, 201, corrected.text)
    out['POST /v1/brains/{slug}/corrections'] = corrected.body
    const act = async (op: string, path: string, body?: Json) => {
      const r = await w.callWeb(web, 'POST', path, body)
      assert.equal(r.status, 200, `${op}: ${r.text}`)
      out[op] = r.body
    }
    await act('POST /v1/entries/{id}/pin', `/v1/entries/${b}/pin`)
    await act('POST /v1/entries/{id}/unpin', `/v1/entries/${b}/unpin`)
    w.advance(1000)
    await act('POST /v1/entries/{id}/schedule', `/v1/entries/${b}/schedule`, {
      reviewAfter: new Date(w.now.getTime() - 60_000).toISOString(),
    })
    out['GET /v1/brains/{slug}/to-review'] = await get('/v1/brains/contract/to-review')
    await act('POST /v1/entries/{id}/forget', `/v1/entries/${b}/forget`, { reason: 'Wrong.' })
    out['GET /v1/brains/{slug}/forgotten'] = await get('/v1/brains/contract/forgotten')
    await act('POST /v1/entries/{id}/recover', `/v1/entries/${b}/recover`)
    return out
  }

  // The proposals inbox as the web works it (PR21): three changes, two approved and one returned with a
  // comment; another proposal returned whole.
  async function inbox(entryId: string): Promise<Record<string, Json>> {
    const out: Record<string, Json> = {}
    const web = await w.web(eric.id)
    const create = (address: string) => ({
      op: 'create',
      address,
      type: 'topic',
      title: `Page ${address}`,
      summary: 'A page.',
      body: 'Text.',
      sources: [{ entryId }],
      reason: 'From the journal.',
    })
    const send = async (title: string, ops: Json[]) => {
      const r = await w.call(eric.key, 'POST', '/v1/brains/contract/proposals', { title, ops })
      assert.equal(r.status, 201, r.text)
      return String((r.body.proposal as Json).id)
    }
    const three = await send('Three pages', [create('inbox/a'), create('inbox/b'), create('inbox/c')])
    const whole = await send('Back whole', [create('inbox/d')])
    out['GET /v1/brains/{slug}/proposals +inbox'] = (
      await w.callWeb(web, 'GET', '/v1/brains/contract/proposals')
    ).body
    out['GET /v1/proposals'] = (await w.callWeb(web, 'GET', '/v1/proposals')).body
    const review = await w.callWeb(web, 'GET', `/v1/proposals/${three}/review`)
    assert.equal(review.status, 200, review.text)
    out['GET /v1/proposals/{id}/review'] = review.body
    const approved = await w.callWeb(web, 'POST', `/v1/proposals/${three}/approve`, {
      fingerprint: review.body.fingerprint,
      approve: [0, 1],
      comment: 'The third page is not needed.',
    })
    assert.equal(approved.status, 200, approved.text)
    out['POST /v1/proposals/{id}/approve'] = approved.body
    const fp = (await w.callWeb(web, 'GET', `/v1/proposals/${whole}/review`)).body.fingerprint
    const returned = await w.callWeb(web, 'POST', `/v1/proposals/${whole}/return`, {
      fingerprint: fp,
      comment: 'Not now.',
    })
    assert.equal(returned.status, 200, returned.text)
    out['POST /v1/proposals/{id}/return'] = returned.body
    return out
  }

  it('every refusal the web meets keeps its status within v1 (ERROR_STATUS, which the fixture obeys)', async () => {
    const lou = await withPassword('Louis')
    const reader = await withPassword('Rita')
    const mo = await withCode('Moira')
    const got: Array<[string, Call]> = []
    const add = async (code: string, r: Promise<Call>) => got.push([code, await r])
    await add(
      'invalid_request',
      w.raw('POST', '/v1/auth/reset/confirm', { body: { token: 'x', password: 1 } }),
    )
    await add('invitation_invalid', w.raw('POST', '/v1/invitations/look', { body: { token: 'nope-nope' } }))
    await add(
      'link_invalid',
      w.raw('POST', '/v1/auth/reset/confirm', { body: { token: 'nope', password: PW } }),
    )
    await add('link_invalid', w.raw('POST', '/v1/auth/reset/look', { body: { token: 'nope-nope' } }))
    await add('unauthorized', w.raw('GET', '/v1/me'))
    await add('bad_credentials', login({ email: lou.email, password: 'not the password at all' }))
    await add('code_required', login({ email: mo.email, password: PW }))
    await add('bad_code', login({ email: mo.email, password: PW, code: '000000' }))
    await add(
      'forbidden',
      w.callWeb(await w.web(reader.id), 'POST', `/v1/admin/accounts/${lou.id}/reset-link`),
    )
    await add('csrf', login({ email: lou.email, password: PW }, {}))
    await add(
      'insecure_connection',
      login(
        { email: lou.email, password: PW },
        { ...WEB, 'x-forwarded-for': '203.0.113.7', 'x-forwarded-proto': 'http' },
      ),
    )
    await add('brain_not_found', w.call(eric.key, 'GET', '/v1/brains/nowhere'))
    await add('brain_not_found', w.call(eric.key, 'GET', '/v1/brains/nowhere/overview'))
    // Creating a brain and inviting people from the web (PR18).
    await add('brain_exists', w.call(eric.key, 'POST', '/v1/brains', { slug: 'contract' }))
    const boss = await withPassword('Boss', { isAdmin: true })
    const bossWeb = await w.web(boss.id)
    await add('email_taken', w.callWeb(bossWeb, 'POST', '/v1/invitations', { emails: [lou.email] }))
    // The email a person put on themselves.
    for (let i = 0; i < 5; i++)
      await w.db.query(
        "INSERT INTO audit (at, actor_id, action, outcome) VALUES ($1, $2, 'auth.email_change', 'ok')",
        [w.clock(), lou.id],
      )
    await add(
      'too_many_changes',
      w.callWeb(await w.web(lou.id), 'POST', '/v1/me/email', { current: PW, email: 'lou.new@example.com' }),
    )
    const off = await withPassword('Off')
    await w.db.query("UPDATE accounts SET emails_off = '{off.true@example.com}' WHERE id = $1", [off.id])
    await add(
      'email_taken_off',
      w.callWeb(await w.web(off.id), 'POST', '/v1/me/email', { current: PW, email: 'off.true@example.com' }),
    )
    // A Sleep of a key that a person stopped.
    const asleep = ((await w.call(eric.key, 'POST', '/v1/brains/contract/sleep', {})).body.sleep as Json).id
    await w.callWeb(await w.web(eric.id), 'POST', `/v1/sleeps/${asleep}/end`, {})
    await add('sleep_stopped', w.call(eric.key, 'POST', '/v1/brains/contract/sleep', {}))
    const emailOfLou = `/v1/admin/accounts/${lou.id}/email`
    await add(
      'email_changed',
      w.callWeb(bossWeb, 'POST', `${emailOfLou}/confirm`, { email: 'x@example.com' }),
    )
    await add('email_confirmed', w.callWeb(bossWeb, 'POST', `${emailOfLou}/free`, { email: lou.email }))
    const his = await w.callWeb(bossWeb, 'POST', '/v1/invitations', { emails: ['his@example.com'] })
    const hisToken = { token: tokenOf((his.body.invitations as Json[])[0]?.link) }
    await add(
      'invitation_for_another',
      w.callWeb(await w.web(lou.id), 'POST', '/v1/invitations/join', hisToken),
    )
    await w.db.query("UPDATE accounts SET email = 'his@example.com' WHERE id = $1", [boss.id])
    await add('invitation_own', w.callWeb(bossWeb, 'POST', '/v1/invitations/join', hisToken))
    await add('not_found', w.callWeb(bossWeb, 'POST', '/v1/invitations/inv_nope/resend'))
    const once = await w.callWeb(bossWeb, 'POST', '/v1/invitations', { emails: ['once@example.com'] })
    const onceId = String((once.body.invitations as Json[])[0]?.id)
    await w.callWeb(bossWeb, 'DELETE', `/v1/invitations/${onceId}`)
    await add('invitation_closed', w.callWeb(bossWeb, 'POST', `/v1/invitations/${onceId}/resend`))
    // A curator, once the installation allows it, cannot take over an invitation still open.
    await w.callWeb(bossWeb, 'PUT', '/v1/admin/settings', { curatorsInvite: true })
    const cura = await withPassword('Cura')
    await w.member('contract', cura.id, 'curator')
    await w.callWeb(bossWeb, 'POST', '/v1/invitations', { emails: ['open@example.com'] })
    await add(
      'invitation_open',
      w.callWeb(await w.web(cura.id), 'POST', '/v1/invitations', {
        emails: ['open@example.com'],
        brains: [{ slug: 'contract', role: 'reader' }],
      }),
    )
    await w.callWeb(bossWeb, 'PUT', '/v1/admin/settings', { curatorsInvite: false })
    // The wiki (PR19): a page that does not exist, and an edit made on a revision that moved on.
    await add('page_not_found', w.call(eric.key, 'GET', '/v1/brains/contract/pages/no/such-page'))
    await add(
      'revision_not_found',
      w.call(eric.key, 'GET', '/v1/brains/contract/pages/growth/intros?revision=99'),
    )
    const ericWeb = await w.web(eric.id)
    await w.callWeb(ericWeb, 'POST', '/v1/brains/contract/wiki/changes', {
      op: 'create',
      address: 'conflict/page',
      type: 'topic',
      title: 'Conflict',
      summary: 'Two edits.',
      body: 'One.',
      reason: 'Contract.',
    })
    await w.callWeb(ericWeb, 'PATCH', '/v1/brains/contract/pages/conflict/page', {
      baseRevision: 1,
      body: 'Two.',
    })
    await add(
      'page_changed',
      w.callWeb(ericWeb, 'PATCH', '/v1/brains/contract/pages/conflict/page', {
        baseRevision: 1,
        body: 'Three.',
      }),
    )
    // The journal (PR20): an edit on a moved revision, a forgotten entry pinned, a topic taken while one
    // waited forgotten, and a supersede that closes a loop.
    const saved = async (body: Json) =>
      String(
        ((await w.call(eric.key, 'POST', '/v1/brains/contract/entries', body)).body.receipt as Json).entryId,
      )
    const e1 = await saved({ type: 'note', title: 'One', content: 'Contract one.' })
    await w.callWeb(ericWeb, 'PATCH', `/v1/entries/${e1}`, {
      baseRevision: 1,
      content: 'Contract one, again.',
    })
    await add(
      'entry_changed',
      w.callWeb(ericWeb, 'PATCH', `/v1/entries/${e1}`, { baseRevision: 1, content: 'x' }),
    )
    await w.callWeb(ericWeb, 'POST', `/v1/entries/${e1}/forget`, { reason: 'Contract.' })
    await add('entry_forgotten', w.callWeb(ericWeb, 'POST', `/v1/entries/${e1}/pin`))
    const t1 = await saved({ type: 'note', title: 'Topic', content: 'First.', topic: 'contract/topic' })
    await w.callWeb(ericWeb, 'POST', `/v1/entries/${t1}/forget`, { reason: 'Contract.' })
    await saved({ type: 'note', title: 'Topic', content: 'Second.', topic: 'contract/topic' })
    await add('topic_taken', w.callWeb(ericWeb, 'POST', `/v1/entries/${t1}/recover`))
    const x = await saved({ type: 'note', title: 'X', content: 'Contract x.' })
    const y = await saved({ type: 'note', title: 'Y', content: 'Contract y.' })
    await w.callWeb(ericWeb, 'POST', '/v1/brains/contract/relations', { from: x, to: y, kind: 'supersedes' })
    await add(
      'relation_cycle',
      w.callWeb(ericWeb, 'POST', '/v1/brains/contract/relations', { from: y, to: x, kind: 'supersedes' }),
    )
    // The inbox (PR21): a key never decides; a proposal decided already, or changed since it was read; an
    // edit written on a revision that moved on; part of a proposal approved without what it needs.
    const created = await w.call(eric.key, 'POST', '/v1/brains/contract/entries', {
      type: 'learning',
      title: 'Inbox',
      content: 'Inbox refusals.',
    })
    const inboxEntry = String((created.body.receipt as Json).entryId)
    const page = (address: string) => ({
      op: 'create',
      address,
      type: 'topic',
      title: `Page ${address}`,
      summary: 'A page.',
      body: 'Text.',
      sources: [{ entryId: inboxEntry }],
      reason: 'Refusals.',
    })
    const propose = async (ops: Json[]) =>
      String(
        (
          (await w.call(eric.key, 'POST', '/v1/brains/contract/proposals', { title: 'Refusals', ops })).body
            .proposal as Json
        ).id,
      )
    const seen = async (id: string) =>
      String((await w.callWeb(ericWeb, 'GET', `/v1/proposals/${id}/review`)).body.fingerprint)
    const decided = await propose([page('refusal/once')])
    await add('web_only', w.call(eric.key, 'GET', `/v1/proposals/${decided}/review`))
    const fpOnce = await seen(decided)
    await w.callWeb(ericWeb, 'POST', `/v1/proposals/${decided}/approve`, { fingerprint: fpOnce })
    await add(
      'already_decided',
      w.callWeb(ericWeb, 'POST', `/v1/proposals/${decided}/approve`, { fingerprint: fpOnce }),
    )
    const old = await propose([page('refusal/replaced')])
    const fpOld = await seen(old)
    await w.call(eric.key, 'POST', '/v1/brains/contract/proposals', {
      title: 'Refusals, again',
      supersedes: old,
      ops: [page('refusal/replaced')],
    })
    await add(
      'proposal_changed',
      w.callWeb(ericWeb, 'POST', `/v1/proposals/${old}/approve`, { fingerprint: fpOld }),
    )
    // It waits, and the page is written meanwhile.
    const at = Number(
      (await w.db.one("SELECT revision FROM pages WHERE address = 'conflict/page'"))?.revision,
    )
    const behind = await propose([
      { op: 'edit', address: 'conflict/page', baseRevision: at, body: 'Four.', reason: 'Old base.' },
    ])
    const meanwhile = await w.callWeb(ericWeb, 'PATCH', '/v1/brains/contract/pages/conflict/page', {
      baseRevision: at,
      body: 'Written meanwhile.',
    })
    assert.equal(meanwhile.status, 200, meanwhile.text)
    await add(
      'stale_base',
      w.callWeb(ericWeb, 'POST', `/v1/proposals/${behind}/approve`, { fingerprint: await seen(behind) }),
    )
    const chain = await propose([
      page('refusal/moved'),
      { op: 'move', address: 'refusal/moved', to: 'refusal/moved-on', reason: 'Rename.' },
    ])
    await add(
      'missing_dependencies',
      w.callWeb(ericWeb, 'POST', `/v1/proposals/${chain}/approve`, {
        fingerprint: await seen(chain),
        approve: [1],
        comment: 'Only the move.',
      }),
    )
    // The profile (PR24): a wrong current password, said without signing out.
    await add(
      'wrong_password',
      w.callWeb(await w.web(reader.id), 'POST', '/v1/me/password', {
        current: 'not the password at all',
        next: 'a newer passphrase',
      }),
    )
    // Brain settings and the administration (PR25a): the last curator and the last administrator stay; a
    // third main key waits for an old one to go; settings saved on a revision someone moved on.
    const solo = await withPassword('Solo')
    const soloWeb = await w.web(solo.id)
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'solo', purpose: 'One curator.' })
    await w.member('solo', solo.id, 'curator')
    await w.member('solo', eric.id, 'reader')
    await add(
      'last_curator',
      w.callWeb(soloWeb, 'PUT', `/v1/brains/solo/members/${solo.id}`, { role: 'reader' }),
    )
    await add('last_curator', w.callWeb(soloWeb, 'DELETE', `/v1/brains/solo/members/${solo.id}`))
    const readFirst = await w.callWeb(soloWeb, 'GET', '/v1/brains/solo/wiki/settings')
    await w.callWeb(soloWeb, 'PUT', '/v1/brains/solo/wiki/settings', { staleDays: 12 })
    await add(
      'settings_changed',
      w.callWeb(soloWeb, 'PUT', '/v1/brains/solo/wiki/settings', {
        staleDays: 13,
        base: { staleDays: readFirst.body.staleDays },
      }),
    )
    const svc = await w.callWeb(bossWeb, 'POST', '/v1/admin/services', { name: 'Two keys' })
    const svcId = String((svc.body.account as Json).id)
    await w.callWeb(bossWeb, 'POST', `/v1/admin/services/${svcId}/keys`, {})
    await add(
      'already_member',
      w.callWeb(soloWeb, 'POST', '/v1/brains/solo/members', { account: eric.id, role: 'curator' }),
    )
    const slow = await w.callWeb(bossWeb, 'POST', '/v1/invitations', {
      emails: ['slow-contract@example.com'],
    })
    const slowId = String((slow.body.invitations as Json[])[0]?.id)
    await w.callWeb(bossWeb, 'POST', `/v1/invitations/${slowId}/resend`)
    await add('too_soon', w.callWeb(bossWeb, 'POST', `/v1/invitations/${slowId}/resend`))
    await add('too_many_main_keys', w.callWeb(bossWeb, 'POST', `/v1/admin/services/${svcId}/keys`, {}))
    // Every other administrator steps down; the last one cannot.
    const admins = (await w.callWeb(bossWeb, 'GET', '/v1/admin/accounts')).body.accounts as Json[]
    for (const a of admins)
      if (a.isAdmin && a.id !== boss.id)
        await w.db.query('UPDATE accounts SET is_admin = false WHERE id = $1', [a.id])
    await add('last_admin', w.callWeb(bossWeb, 'PATCH', `/v1/admin/accounts/${boss.id}`, { isAdmin: false }))
    for (const a of admins)
      if (a.isAdmin && a.id !== boss.id)
        await w.db.query('UPDATE accounts SET is_admin = true WHERE id = $1', [a.id])
    await add('no_logo', w.raw('GET', '/v1/branding/logo'))
    // The copies and the installation key (B7 PR30): this installation has no folder for copies.
    await add('reauth_failed', w.callWeb(bossWeb, 'POST', '/v1/admin/installation-key', {}))
    await add('backups_not_set_up', w.callWeb(bossWeb, 'POST', '/v1/admin/backups', {}))
    got.push(...(await copyRefusals()))
    got.push(...(await updateRefusals()))
    // The logo (G3) and the key of the meaning provider in use (PR25b).
    const logo = (contentType: string, data: Buffer) =>
      w.callWeb(bossWeb, 'PUT', '/v1/admin/branding/logo', { contentType, data: data.toString('base64') })
    await add('invalid_image', logo('image/svg+xml', SVG))
    await add('image_too_large', logo('image/png', png(4, 4, { pad: 2_200_000 })))
    await w.callWeb(bossWeb, 'PUT', '/v1/admin/meaning/providers/openai', {
      key: 'sk-contract-0123456789abcdef',
    })
    await w.callWeb(bossWeb, 'PUT', '/v1/admin/meaning', { provider: 'openai', accept: true })
    await add('provider_in_use', w.callWeb(bossWeb, 'DELETE', '/v1/admin/meaning/providers/openai'))
    await w.callWeb(bossWeb, 'DELETE', '/v1/admin/meaning')
    await w.callWeb(bossWeb, 'DELETE', '/v1/admin/mail')
    await add('mail_not_set_up', w.callWeb(bossWeb, 'POST', '/v1/admin/mail/test', {}))
    // Exports (review of PR31): two being prepared already; a disk short of room.
    EXPORT_STATE.building = EXPORT_LIMITS.building
    await add('export_busy', w.callWeb(ericWeb, 'GET', '/v1/brains/contract/export?format=readable'))
    EXPORT_STATE.building = 0
    const room = EXPORT_LIMITS.minFreeBytes
    EXPORT_LIMITS.minFreeBytes = Number.MAX_SAFE_INTEGER
    await add('export_no_space', w.callWeb(ericWeb, 'GET', '/v1/brains/contract/export?format=readable'))
    EXPORT_LIMITS.minFreeBytes = room
    // Imports (B7 PR32): into a brain with content; a zip it cannot read; one over 50 MB.
    const upload = async (slug: string, bytes: Buffer): Promise<Call> => {
      const res = await fetch(`${w.base}/v1/brains/${slug}/import?name=x.zip`, {
        method: 'POST',
        headers: {
          cookie: `rscb_session=${ericWeb}`,
          'x-requested-with': 'rsc-brain-web',
          'content-type': 'application/zip',
        },
        body: new Uint8Array(bytes),
      })
      const text = await res.text()
      return { status: res.status, body: text ? JSON.parse(text) : {}, text }
    }
    await add('brain_not_empty', upload('contract', Buffer.from('PK')))
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'contract-import', name: 'Contract import' })
    await add('invalid_archive', upload('contract-import', Buffer.from('not a zip')))
    await add('archive_too_large', upload('contract-import', Buffer.alloc(50 * 1024 * 1024 + 1)))
    IMPORT_STATE.running = 1
    await add('import_busy', upload('contract-import', Buffer.from('PK')))
    IMPORT_STATE.running = 0
    // A body that stops coming (second pass on PR32): 408.
    const stalled = (slug: string): Promise<Call> =>
      new Promise((resolve) => {
        const u = new URL(w.base)
        let got = ''
        const s = connect(Number(u.port), u.hostname, () =>
          s.write(
            `POST /v1/brains/${slug}/import?name=x.zip HTTP/1.1\r\nHost: ${u.host}\r\nContent-Type: application/zip\r\nX-Requested-With: rsc-brain-web\r\nCookie: rscb_session=${ericWeb}\r\nContent-Length: 100\r\n\r\nPK`,
          ),
        )
        s.on('data', (d) => {
          got += d.toString('utf8')
        })
        s.on('error', () => {})
        s.on('close', () => {
          const text = got.slice(got.indexOf('\r\n\r\n') + 4)
          const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
          resolve({
            status: Number(/HTTP\/1\.1 (\d{3})/.exec(got)?.[1]),
            body: json ? JSON.parse(json) : {},
            text,
          })
        })
      })
    const was = IMPORT_LIMITS.stallMs
    IMPORT_LIMITS.stallMs = 200
    await add('upload_timeout', stalled('contract-import'))
    IMPORT_LIMITS.stallMs = was
    // F1-PR2: what only the main key of a service account asks.
    await add(
      'key_not_allowed',
      w.call(eric.key, 'POST', '/v1/access', { person: 'x', brains: ['contract'] }),
    )
    const keyed = { type: 'note', title: 'Once', content: 'First.', requestKey: 'contract-reused' }
    await w.call(eric.key, 'POST', '/v1/brains/contract/entries', keyed)
    await add(
      'request_key_reused',
      w.call(eric.key, 'POST', '/v1/brains/contract/entries', { ...keyed, content: 'Another.' }),
    )
    // Undoing (spec learning-memory A2), in a brain where what an agent changes applies at once.
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'contract-undo', purpose: 'Undo refusals.' })
    w.allWait = false
    const undoEntry = String(
      (
        (
          await w.call(eric.key, 'POST', '/v1/brains/contract-undo/entries', {
            type: 'learning',
            title: 'Undo',
            content: 'Undo refusals.',
          })
        ).body.receipt as Json
      ).entryId,
    )
    const applied = await w.call(eric.key, 'POST', '/v1/brains/contract-undo/proposals', {
      title: 'Applied at once',
      ops: [{ ...page('undo/one'), sources: [{ entryId: undoEntry }] }],
    })
    const chg = String(applied.body.undo)
    await add('change_changed', w.call(eric.key, 'GET', `/v1/wiki/changes/${chg}?offset=1&snapshot=older`))
    await w.callWeb(ericWeb, 'PATCH', '/v1/brains/contract-undo/pages/undo/one', {
      baseRevision: 1,
      body: 'By hand.',
    })
    await add('undo_conflict', w.callWeb(ericWeb, 'POST', `/v1/wiki/changes/${chg}/undo`, {}))
    await add(
      'protect_web_only',
      w.call(eric.key, 'PUT', '/v1/brains/contract-undo/protection/undo/one', { protected: true }),
    )
    await w.callWeb(ericWeb, 'PUT', '/v1/brains/contract-undo/protection/undo/one', { protected: true })
    await add(
      'undo_needs_person',
      w.call(await wikiKey(ericWeb, 'contract-undo'), 'POST', `/v1/wiki/changes/${chg}/undo`, {
        overwrite: ['undo/one'],
      }),
    )
    await w.callWeb(ericWeb, 'PUT', '/v1/brains/contract-undo/protection/undo/one', { protected: false })
    await w.callWeb(ericWeb, 'POST', `/v1/wiki/changes/${chg}/undo`, { overwrite: ['undo/one'] })
    // A revision the undo would go back to, purged since.
    await w.callWeb(ericWeb, 'POST', '/v1/brains/contract-undo/wiki/changes', {
      op: 'create',
      address: 'undo/two',
      type: 'topic',
      title: 'Two',
      summary: 'Two.',
      body: 'A secret word.',
      reason: 'Contract.',
    })
    const edited = await w.call(eric.key, 'POST', '/v1/brains/contract-undo/proposals', {
      title: 'Edit two',
      ops: [{ op: 'edit', address: 'undo/two', baseRevision: 1, body: 'Plain words.', reason: 'Contract.' }],
    })
    const purged = await w.callWeb(bossWeb, 'POST', '/v1/brains/contract-undo/wiki/purge', {
      address: 'undo/two',
      revision: 1,
      text: ['A secret word.'],
      reason: 'Contract.',
    })
    assert.equal(purged.status, 200, purged.text)
    await add('undo_purged', w.callWeb(ericWeb, 'POST', `/v1/wiki/changes/${edited.body.undo}/undo`, {}))
    // A proposal with one part applied and one waiting on a protected page.
    await w.callWeb(ericWeb, 'POST', '/v1/brains/contract-undo/wiki/changes', {
      op: 'create',
      address: 'undo/guard',
      type: 'topic',
      title: 'Guard',
      summary: 'Guard.',
      body: 'Guard.',
      reason: 'Contract.',
    })
    await w.callWeb(ericWeb, 'PUT', '/v1/brains/contract-undo/protection/undo/guard', { protected: true })
    const half = await w.call(eric.key, 'POST', '/v1/brains/contract-undo/proposals', {
      title: 'Half',
      ops: [
        { ...page('undo/half'), sources: [{ entryId: undoEntry }] },
        { op: 'link', address: 'undo/guard', kind: 'related', to: 'undo/half', reason: 'See.' },
      ],
    })
    const halfId = String((half.body.proposal as Json).id)
    const halfSeen = async () =>
      String((await w.callWeb(ericWeb, 'GET', `/v1/proposals/${halfId}/review`)).body.fingerprint)
    await add(
      'not_held',
      w.callWeb(ericWeb, 'POST', `/v1/proposals/${halfId}/approve`, {
        fingerprint: await halfSeen(),
        approve: [0],
      }),
    )
    // The applied part undone underneath (an undo discards what waits on it; this guards a decision that raced it).
    await w.db.query("UPDATE proposal_ops SET status = 'undone' WHERE proposal_id = $1 AND idx = 0", [halfId])
    await add(
      'dependency_undone',
      w.callWeb(ericWeb, 'POST', `/v1/proposals/${halfId}/approve`, {
        fingerprint: await halfSeen(),
        approve: [1],
      }),
    )
    // «Fine as it is»: a page that is no problem, a number that is another now, and a key against a protected page.
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'contract-health', purpose: 'Health.' })
    const fine = '/v1/brains/contract-health/wiki/health/ok'
    for (const address of ['fine/a', 'fine/b'])
      await w.callWeb(ericWeb, 'POST', '/v1/brains/contract-health/wiki/changes', {
        op: 'create',
        address,
        type: 'topic',
        title: address,
        summary: '',
        body: 'x',
        ...(address === 'fine/b' ? { links: [{ kind: 'contradicts', to: 'fine/a' }] } : {}),
      })
    const [items, reason] = [[{ address: 'fine/a' }], 'Contract.']
    await add('not_a_problem', w.callWeb(ericWeb, 'POST', fine, { kind: 'long', ok: true, items, reason }))
    await add(
      'health_changed',
      w.callWeb(ericWeb, 'POST', fine, { kind: 'conflicts', ok: true, all: true, count: 7, reason }),
    )
    // He has more than one key by now: the one used below.
    const ericKey = await w.db.one('SELECT id FROM credentials WHERE secret_hash = $1', [
      hashSecret(eric.key),
    ])
    await w.callWeb(ericWeb, 'PUT', `/v1/brains/contract-health/wiki/writers/${ericKey?.id}`)
    await w.callWeb(ericWeb, 'PUT', '/v1/brains/contract-health/protection/fine/a', { protected: true })
    await add(
      'waits_for_person',
      w.call(eric.key, 'POST', fine, {
        kind: 'conflicts',
        ok: true,
        items: [{ address: 'fine/a', other: 'fine/b' }],
        reason,
      }),
    )
    await add('no_such_route', w.raw('GET', '/v1/nowhere'))
    await add('setup_done', w.raw('GET', '/v1/setup'))
    // Companion mode (F1-PR11), on an installation of its own that waits for rsc-factory.
    const waiting = await world({
      fresh: true,
      trustedProxies: [],
      companion: {
        token: 'c0ffee'.repeat(11),
        network: '127.0.0.0/8',
        gateway: null,
        factoryUrl: 'https://factory.example.com',
        publicUrl: null,
      },
    })
    await add('companion_pending', waiting.raw('GET', '/v1/setup'))
    await waiting.close()
    await add(
      'setup_done',
      w.raw('POST', '/v1/setup', {
        headers: WEB,
        body: {
          name: 'Again',
          publicUrl: 'http://localhost',
          admin: { name: 'A', email: 'a@example.com', password: PW },
        },
      }),
    )
    // The brake: five failures in a row, then the sixth attempt is refused for a while.
    for (let i = 0; i < 5; i++) await login({ email: 'brake@example.com', password: 'nope nope nope' })
    await add('too_many_attempts', login({ email: 'brake@example.com', password: 'nope nope nope' }))
    for (const [code, r] of got) {
      assert.deepEqual([r.status, r.body.error?.code], [ERROR_STATUS[code], code], `${code}: ${r.text}`)
    }
    // Every code of the table was provoked here, but the one no request causes on purpose.
    assert.deepEqual(
      Object.keys(ERROR_STATUS)
        .filter((c) => c !== 'internal' && !got.some(([g]) => g === c))
        .sort(),
      [],
    )
  })

  it('CA18: every refusal keeps its shape: code, message, how to proceed', async () => {
    const r = await w.call(eric.key, 'GET', '/v1/brains/nowhere')
    assert.deepEqual(Object.keys(r.body.error ?? {}).sort(), ['code', 'howToProceed', 'message'])
    const err = ((doc.components as Json).schemas as Record<string, Schema>).Error as Schema
    assert.deepEqual(err.required, ['error'])
    assert.deepEqual(err.properties?.error?.required, ['code', 'message', 'howToProceed'])
  })
})
