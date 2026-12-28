// The standard sign-in of MCP (spec B4 «Conexiones»): the metadata agents read to find it, dynamic
// registration, the sign-in and consent pages, the code exchange and refresh, and revocation. The pages
// cannot be framed by another site, and consenting needs a token tied to the person's session.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { type Principal, resolveKey } from '../../auth/principal.ts'
import { AppError } from '../../core/errors.ts'
import {
  type AuthzRequest,
  checkClientAndReturn,
  checkRequest,
  consentBrains,
  consentDefaults,
  exchangeCode,
  hostOf,
  issueCode,
  issuer,
  OAuthError,
  refreshGrant,
  registerClient,
  resourceOf,
  revokeByToken,
} from '../../domain/connections.ts'
import { stillOpen } from '../../domain/keys.ts'
import { signIn } from '../../domain/login.ts'
import { maintenance } from '../../domain/maintenance.ts'
import { obj } from '../input.ts'
import { retryAfter } from '../maintenance.ts'
import { type PublicReq, publicRoute, type Reply, type Route } from '../router.ts'
import { cookie } from './auth.ts'
import { DOOR_PICTURE } from './oauth-picture.ts'
import { type PageLocale, pageLocale, pageMessage, pageWords } from './oauth-text.ts'

const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'x-frame-options': 'DENY',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  'referrer-policy': 'no-referrer',
}
const FORM_COOKIE = 'rscb_form'

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  )

// Forms are signed with the installation secret (or, without one, a key that lives as long as the process).
const PROCESS_KEY = randomBytes(32).toString('hex')
const sign = (r: PublicReq, what: string) =>
  createHmac('sha256', r.secret ?? PROCESS_KEY)
    .update(what)
    .digest('base64url')
const sameText = (a: string, b: string) => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

// The look of the web's doors, drawn by the server without JavaScript: the brain at the left, here a still drawing
// (these pages give permissions, so they run no script and their policy allows none), the form at the right, IBM Plex served by this installation (/fonts, the same files as
// the web's), sentence case, the one main action near black. With no script there is no choice to read, so the
// page follows the system: light or dark, with more contrast when it asks for it.
const FONTS = [
  ['IBM Plex Sans', 400, 'ibm-plex-sans-latin1-400'],
  ['IBM Plex Sans', 500, 'ibm-plex-sans-latin1-500'],
  ['IBM Plex Sans', 600, 'ibm-plex-sans-latin1-600'],
  ['IBM Plex Mono', 400, 'ibm-plex-mono-latin1-400'],
] as const
const LIGHT =
  '--ground:#f9fbfc;--surface:#ffffff;--raised:#f4f6f8;--border:#e8eaec;--rule:#f0f1f2;--control:#878a8e;--text:#131416;--muted:#5d5f60;--focus:#1b6c80;--accent:#1b6c80;--warm:#d08a0f;--negative:#c4242a;--warn-bg:#fffbeb;--warn-ink:#92400e;--primary:#131416;--primary-ink:#ffffff;--focus-w:2px'
const DARK =
  '--ground:#0a0b0c;--surface:#1a1b1d;--raised:#1e2022;--border:#45474b;--rule:#202224;--control:#868a90;--text:#f2f3f4;--muted:#b4b7bb;--focus:#5fb3c7;--accent:#5fb3c7;--warm:#f0a030;--negative:#f0787c;--warn-bg:#36260f;--warn-ink:#f3cd94;--primary:#f2f3f4;--primary-ink:#131416'
const CONTRAST =
  '--ground:#ffffff;--surface:#ffffff;--raised:#f2f2f2;--border:#595959;--rule:#767676;--control:#595959;--text:#000000;--muted:#3d3d3d;--focus:#000000;--accent:#0b4f60;--warm:#8c2f00;--negative:#a3161b;--warn-bg:#fff6dd;--warn-ink:#4d2203;--primary:#000000;--primary-ink:#ffffff;--focus-w:3px'
const CONTRAST_DARK =
  '--ground:#000000;--surface:#000000;--raised:#161616;--border:#a3a3a3;--rule:#8a8a8a;--control:#b8b8b8;--text:#ffffff;--muted:#d4d4d4;--focus:#ffffff;--accent:#8adcf0;--warm:#ffb84d;--negative:#ffb3af;--warn-bg:#3a2600;--warn-ink:#ffe7bd;--primary:#ffffff;--primary-ink:#000000;--focus-w:3px'
export const PAGE_STYLE = `${FONTS.map(([family, weight, file]) => `@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};font-display:swap;src:url("/fonts/${file}.woff2") format("woff2")}`).join('\n')}
:root{color-scheme:light;${LIGHT}}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;${DARK}}}
@media (prefers-contrast:more){:root{color-scheme:light;${CONTRAST}}fieldset,.warn{border-color:var(--border)}.stage{border-right:1px solid var(--border)}}
@media (prefers-contrast:more) and (prefers-color-scheme:dark){:root{color-scheme:dark;${CONTRAST_DARK}}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;grid-template-columns:minmax(0,1fr) clamp(420px,40vw,600px);background:var(--surface);color:var(--text);font:16px/24px "IBM Plex Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow-wrap:anywhere}
.stage{position:sticky;top:0;height:100vh;overflow:hidden;background:color-mix(in srgb,var(--accent) 7%,var(--ground))}.stage svg{position:absolute;inset:0;width:100%;height:100%;fill:none;stroke-linecap:round}.stage .cold{stroke:var(--accent)}.stage .warm{stroke:var(--warm)}.stage p{position:absolute;margin:0;left:32px}.stage .name{top:32px;right:32px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;font-size:18px}.stage .words{bottom:32px;max-width:22ch;font:500 24px/32px "IBM Plex Sans",system-ui,sans-serif;text-wrap:balance}
main{display:grid;align-content:center;justify-items:center;padding:48px 32px}.card{width:100%;max-width:440px}
@media (max-width:899px){body{grid-template-columns:minmax(0,1fr);grid-template-rows:clamp(132px,24vh,260px) minmax(0,1fr)}.stage{position:relative;height:auto}.stage .words{display:none}.stage p{left:20px}.stage .name{top:16px;right:20px}.stage svg{top:36px;height:calc(100% - 40px)}main{align-content:start;padding:24px 20px}}
h1{font:600 26px/34px "IBM Plex Sans",system-ui,sans-serif;margin:0 0 8px}p{margin:8px 0}.muted{color:var(--muted);font-size:14px;line-height:20px}
label{display:block;margin:16px 0 8px;font-weight:500}input[type=email],input[type=password],input[type=text]{width:100%;height:48px;padding:0 12px;border:1px solid var(--control);border-radius:6px;background:var(--surface);color:inherit;font:inherit}
fieldset{border:0;border-top:1px solid var(--rule);margin:16px 0;padding:12px 0 0}legend{font-weight:500;color:var(--text);padding:0 8px 0 0}
.opt{display:flex;gap:8px;align-items:baseline;margin:8px 0;font-weight:400}.warn{background:var(--warn-bg);color:var(--warn-ink);border:1px solid color-mix(in srgb,var(--warn-ink) 35%,var(--warn-bg));border-radius:8px;padding:10px 12px;margin:12px 0}
.domain{font-family:"IBM Plex Mono",ui-monospace,Menlo,monospace;font-weight:400}.row{display:flex;flex-wrap:wrap;gap:12px;margin-top:24px}
input[type=checkbox],input[type=radio]{appearance:none;-webkit-appearance:none;position:relative;flex:none;width:16px;height:16px;margin:2px 0 0;border:1px solid var(--control);background:var(--surface);color:inherit}input[type=checkbox]{border-radius:4px}input[type=radio]{border-radius:50%}input[type=checkbox]:checked,input[type=radio]:checked{background:var(--text);border-color:var(--text)}input[type=checkbox]:checked::after{content:"";position:absolute;left:4px;top:1px;width:4px;height:8px;border:solid var(--surface);border-width:0 2px 2px 0;transform:rotate(45deg)}input[type=radio]:checked{box-shadow:inset 0 0 0 3px var(--surface)}
button{flex:1 1 auto;min-height:48px;padding:0 16px;border-radius:6px;border:1px solid var(--control);font:inherit;font-weight:500;cursor:pointer;background:var(--surface);color:inherit}
button.primary{background:var(--primary);border-color:var(--primary);color:var(--primary-ink)}button:disabled{opacity:.55;cursor:not-allowed}button:focus-visible,input:focus-visible,a:focus-visible{outline:var(--focus-w,2px) solid var(--focus);outline-offset:2px}
a{color:inherit;text-underline-offset:3px}strong,b{font-weight:600}.error{color:var(--negative);font-weight:500}.error::before{content:"! ";font-weight:600}
@media (max-width:899px) and (max-height:760px),(max-width:359px) and (max-height:860px),(max-height:560px){body{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}.stage{position:relative;height:auto;border-right:0}.stage svg,.stage .words{display:none}.stage .name{position:static;padding:8px 20px}main{align-content:start;padding:12px 20px}h1{font-size:20px;line-height:26px}.warn{margin-top:8px}}
@media (forced-colors:active){button,input{border-color:CanvasText}input[type=checkbox]:checked,input[type=radio]:checked{background:Highlight;border-color:Highlight}input[type=checkbox]:checked::after{border-color:HighlightText}input[type=radio]:checked{box-shadow:inset 0 0 0 3px Canvas}}`

// The installation's name on these pages (they are drawn without the web's script, so the server says it). Read
// once per request that draws a page; the default until an administrator names it. A read that fails keeps the
// last name read, so one failing request never relabels another drawn at the same time.
let installation = 'rsc-brain'
async function readName(db: PublicReq['db']): Promise<void> {
  try {
    const r = await db.one<{ name: string | null }>('SELECT name FROM installation WHERE id = 1')
    installation = r?.name?.trim() || 'rsc-brain'
  } catch {
    // keep the last name read
  }
}

function page(
  title: string,
  body: string,
  status = 200,
  headers: Record<string, string | string[]> = {},
  lang: PageLocale = 'en',
): Reply {
  const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${esc(installation)}</title><style>
${PAGE_STYLE}</style></head><body><div class="stage"><p class="name">${esc(installation)}</p>${DOOR_PICTURE}<p class="words">${esc(pageWords(lang).doorWords)}</p></div><main><div class="card">${body}</div></main></body></html>`
  return { status, body: html, headers: { ...PAGE_HEADERS, ...headers } }
}

const errorPage = (l: PageLocale, message: string, status = 400) => {
  const t = pageWords(l)
  return page(
    t.cannotConnectTitle,
    `<h1>${esc(t.cannotConnect)}</h1><p class="error">${esc(pageMessage(l, message))}</p><p class="muted">${esc(t.nothingShared)}</p>`,
    status,
    {},
    l,
  )
}
const langOf = (r: PublicReq) => pageLocale(r.headers as Record<string, string | string[] | undefined>)

// While rsc-brain is under maintenance the sign-in and consent forms write nothing (spec B7 C12): a page in
// English with Retry-After, and a link back to the start of the same connection. Null when there is none.
async function maintenancePage(r: PublicReq, q: Record<string, string>): Promise<Reply | null> {
  const m = await maintenance.current(r.db, r.clock())
  if (!m) return null
  const seconds = retryAfter(m, r.clock())
  const again = `/oauth/authorize?${new URLSearchParams(q).toString()}`
  const l = langOf(r)
  const t = pageWords(l)
  return page(
    t.updatingTitle,
    `<h1>${esc(t.updating(installation))}</h1><p>${esc(t.tryAgainIn(installation, seconds))}</p><p><a href="${esc(again)}">${esc(t.tryAgain)}</a></p><p class="muted">${esc(t.nothingChanged)}</p>`,
    503,
    { 'retry-after': String(seconds) },
    l,
  )
}

// The query of the request, refusing a parameter given twice (the standard asks for that).
function queryOf(q: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of q) {
    if (Object.hasOwn(out, k)) throw new OAuthError(400, 'invalid_request', `"${k}" is given more than once.`)
    out[k] = v
  }
  return out
}

const AUTHZ_KEYS = [
  'response_type',
  'client_id',
  'redirect_uri',
  'state',
  'code_challenge',
  'code_challenge_method',
  'resource',
  'scope',
]
const hidden = (q: Record<string, string>) =>
  AUTHZ_KEYS.filter((k) => q[k] !== undefined)
    .map((k) => `<input type="hidden" name="${k}" value="${esc(q[k] as string)}">`)
    .join('')

function back(redirectUri: string, params: Record<string, string | null>): Reply {
  const u = new URL(redirectUri)
  for (const [k, v] of Object.entries(params)) if (v !== null) u.searchParams.set(k, v)
  return {
    status: 303,
    body: '',
    headers: { location: u.toString(), 'content-type': 'text/plain', 'referrer-policy': 'no-referrer' },
  }
}

async function personOf(r: PublicReq): Promise<Principal | null> {
  if (!r.cookie) return null
  try {
    const p = await resolveKey(r.db, r.cookie, r.clock(), 'cookie', r.conn)
    return p.kind === 'person' && p.credential.kind === 'web' ? p : null
  } catch {
    return null
  }
}

function loginPage(
  r: PublicReq,
  q: Record<string, string>,
  clientName: string,
  message?: string,
  status = 200,
): Reply {
  const nonce = randomBytes(16).toString('base64url')
  const params = new URLSearchParams(q).toString()
  const l = langOf(r)
  const t = pageWords(l)
  return page(
    t.signInTitle,
    `<h1>${esc(t.signInToConnect)}</h1><p><strong>${esc(clientName)}</strong> ${esc(t.wantsToConnect)} ${esc(t.signInFirst)}</p>
${message ? `<p class="error" role="alert">${esc(message)}</p>` : ''}
<form method="post" action="/oauth/login">
<input type="hidden" name="nonce" value="${nonce}"><input type="hidden" name="csrf" value="${sign(r, `login:${nonce}`)}">
<input type="hidden" name="continue" value="${esc(params)}">
<label for="email">${esc(t.email)}</label><input id="email" name="email" type="email" autocomplete="username" required autofocus>
<label for="password">${esc(t.password)}</label><input id="password" name="password" type="password" autocomplete="current-password" required>
<label for="code">${esc(t.code)} <span class="muted">${esc(t.codeOnlyIf)}</span></label><input id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code">
<div class="row"><button class="primary" type="submit">${esc(t.signIn)}</button></div></form>`,
    status,
    {
      'set-cookie': `${FORM_COOKIE}=${nonce}; Path=/oauth; HttpOnly; SameSite=Lax; Max-Age=900${r.conn.encrypted ? '; Secure' : ''}`,
    },
    l,
  )
}

// The consent form is signed for this session and this very request (client, return, challenge).
const consentKey = (who: Principal, a: AuthzRequest) =>
  `consent:${who.credential.id}:${a.client.clientId}:${a.redirectUri}:${a.challenge}`

async function consentPage(
  r: PublicReq,
  who: Principal,
  a: AuthzRequest,
  q: Record<string, string>,
  message?: string,
): Promise<Reply> {
  const brains = await consentBrains(r.db, who.accountId)
  const hint =
    /(?:^|;\s*)rscb_connect=([a-z0-9-]{1,64})(?:;|$)/.exec(String(r.headers.cookie ?? ''))?.[1] ?? null
  const start = await consentDefaults(r.db, who.accountId, brains, hint, a.scope)
  const l = langOf(r)
  const t = pageWords(l)
  const shown = hostOf(a.redirectUri).replace(' (this computer)', ` ${t.thisComputer}`)
  // «All my brains, including later ones» (F38): an explicit choice, never ticked for the person. It reaches each
  // brain they are an active member of at the time of each request, with their role there, and nothing else.
  const every = brains.length
    ? `<label class="opt"><input type="checkbox" name="all_brains" value="on" aria-describedby="all-hint"> <span><strong>${esc(t.allBrains)}</strong><br><span class="muted" id="all-hint">${esc(t.allBrainsHint)}</span></span></label><p class="muted">${esc(t.orThese)}</p>`
    : ''
  const list = brains.length
    ? brains
        .map(
          (b) =>
            `<label class="opt"><input type="checkbox" name="brain_${esc(b.id)}" value="on"${start.brainIds.has(b.id) ? ' checked' : ''}> <span><strong>${esc(b.name)}</strong> <span class="muted">${esc(b.slug)} · ${esc(t.youAre(t.roles[b.role] ?? b.role))}</span></span></label>`,
        )
        .join('')
    : `<p class="muted">${esc(t.noBrains)}</p>`
  return page(
    t.connectTitle,
    `<h1>${esc(t.connect(a.client.name))}</h1>
<div class="warn">${esc(t.declared)} <span class="domain">${esc(shown)}</span>. ${esc(t.approveOnlyIf)}</div>
${message ? `<p class="error" role="alert">${esc(pageMessage(l, message))}</p>` : ''}
<p>${esc(a.scope?.includes('write') ? t.asksReadWrite : t.asksRead)} ${esc(t.neverMore)}</p>
<form method="post" action="/oauth/authorize">${hidden(q)}
<input type="hidden" name="csrf" value="${sign(r, consentKey(who, a))}">
<fieldset><legend>${esc(t.brainsLegend)}</legend>${every}${list}</fieldset>
<fieldset><legend>${esc(t.permission)}</legend>
<label class="opt"><input type="radio" name="perm" value="read"${start.perm === 'read' ? ' checked' : ''}> ${esc(t.read)}</label>
<label class="opt"><input type="radio" name="perm" value="write"${start.perm === 'write' ? ' checked' : ''}> ${esc(t.readWrite)}</label></fieldset>
<p class="muted">${esc(t.signedInAs(who.name))} ${esc(t.endAnyTime)}</p>
<div class="row"><button type="submit" name="decision" value="deny">${esc(t.deny)}</button><button class="primary" type="submit" name="decision" value="approve"${brains.length ? '' : ' disabled'}>${esc(t.approve)}</button></div></form>`,
    200,
    {},
    l,
  )
}

// Step one of the authorize page, shared by GET and POST: who the client is and where it goes back.
async function authorize(r: PublicReq, q: Record<string, string>) {
  const base = await checkClientAndReturn(r.db, r.clock, q, r.fetchPolicy)
  const iss = await issuer(r.db)
  try {
    return { a: await checkRequest(r.db, q, base), iss }
  } catch (err) {
    if (!(err instanceof OAuthError)) throw err
    return {
      reply: back(base.redirectUri, {
        error: err.error,
        error_description: err.description,
        state: typeof q.state === 'string' ? q.state : null,
        iss,
      }),
    }
  }
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Reply => ({
  status,
  body,
  headers: { 'access-control-allow-origin': '*', ...headers },
})

const oauthError = (err: unknown): Reply => {
  if (err instanceof OAuthError)
    return json(err.status, { error: err.error, error_description: err.description })
  if (err instanceof AppError && err.status < 500)
    return json(400, { error: 'invalid_request', error_description: err.message })
  throw err
}

export const oauthRoutes: Route[] = [
  publicRoute('GET /.well-known/oauth-protected-resource', async (r) => protectedResource(r)),
  publicRoute('GET /.well-known/oauth-protected-resource/mcp', async (r) => protectedResource(r)),
  publicRoute('GET /.well-known/oauth-authorization-server', async (r) => {
    const iss = await issuer(r.db)
    return json(200, {
      issuer: iss,
      authorization_endpoint: `${iss}/oauth/authorize`,
      token_endpoint: `${iss}/oauth/token`,
      registration_endpoint: `${iss}/oauth/register`,
      revocation_endpoint: `${iss}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['brain:read', 'brain:write'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    })
  }),
  publicRoute('POST /oauth/register', async (r) => {
    try {
      return json(201, await registerClient(r.db, r.clock, obj(r.body)))
    } catch (err) {
      return oauthError(err)
    }
  }),
  publicRoute('GET /oauth/authorize', async (r) => {
    await readName(r.db)
    let q: Record<string, string>
    let step: Awaited<ReturnType<typeof authorize>>
    try {
      q = queryOf(r.query)
      step = await authorize(r, q)
    } catch (err) {
      if (err instanceof OAuthError) return errorPage(langOf(r), err.description)
      throw err
    }
    if (step.reply) return step.reply
    const who = await personOf(r)
    if (!who) return loginPage(r, q, step.a.client.name)
    return consentPage(r, who, step.a, q)
  }),
  publicRoute(
    'POST /oauth/login',
    async (r) => {
      await readName(r.db)
      const b = obj(r.body) as Record<string, unknown>
      const text = (k: string) => (typeof b[k] === 'string' ? (b[k] as string) : '')
      const paused = await maintenancePage(
        r,
        Object.fromEntries(new URLSearchParams(text('continue'))) as Record<string, string>,
      )
      if (paused) return paused
      let q: Record<string, string>
      let step: Awaited<ReturnType<typeof authorize>>
      try {
        q = queryOf(new URLSearchParams(text('continue')))
        step = await authorize(r, q)
      } catch (err) {
        if (err instanceof OAuthError) return errorPage(langOf(r), err.description)
        throw err
      }
      if (step.reply) return step.reply
      const formNonce = /(?:^|;\s*)rscb_form=([A-Za-z0-9_-]+)/.exec(String(r.headers.cookie ?? ''))?.[1] ?? ''
      if (
        !formNonce ||
        formNonce !== text('nonce') ||
        !sameText(text('csrf'), sign(r, `login:${formNonce}`))
      ) {
        return loginPage(r, q, step.a.client.name, pageWords(langOf(r)).formExpired, 403)
      }
      try {
        const s = await signIn(r.db, r.clock, r.conn, r.secret, {
          email: text('email'),
          password: text('password'),
          ...(text('code') ? { code: text('code') } : {}),
        })
        return {
          status: 303,
          body: '',
          headers: {
            location: `/oauth/authorize?${new URLSearchParams(q).toString()}`,
            'content-type': 'text/plain',
            'set-cookie': cookie(s.session, r.conn),
          },
        }
      } catch (err) {
        if (err instanceof AppError && err.status < 500) {
          const l = langOf(r)
          return loginPage(
            r,
            q,
            step.a.client.name,
            `${pageMessage(l, err.message)} ${pageMessage(l, err.howToProceed)}`,
            err.status,
          )
        }
        throw err
      }
    },
    // The forms answer maintenance with a page of their own (above), not with JSON.
    { maintenance: 'own' },
  ),
  publicRoute(
    'POST /oauth/authorize',
    async (r) => {
      await readName(r.db)
      const b = obj(r.body) as Record<string, string>
      const q: Record<string, string> = {}
      for (const k of AUTHZ_KEYS) if (typeof b[k] === 'string') q[k] = b[k]
      const paused = await maintenancePage(r, q)
      if (paused) return paused
      let step: Awaited<ReturnType<typeof authorize>>
      try {
        step = await authorize(r, q)
      } catch (err) {
        if (err instanceof OAuthError) return errorPage(langOf(r), err.description)
        throw err
      }
      if (step.reply) return step.reply
      const who = await personOf(r)
      if (!who) return errorPage(langOf(r), pageWords(langOf(r)).sessionEnded, 401)
      const a = step.a
      // The approval must come from this page, in this session: another site cannot make it.
      if (typeof b.csrf !== 'string' || !sameText(b.csrf, sign(r, consentKey(who, a)))) {
        return errorPage(langOf(r), pageWords(langOf(r)).notFromPage, 403)
      }
      if (b.decision !== 'approve') {
        return back(a.redirectUri, {
          error: 'access_denied',
          error_description: 'The person denied it.',
          state: a.state,
          iss: step.iss,
        })
      }
      const brainIds = Object.keys(b)
        .filter((k) => k.startsWith('brain_') && b[k] === 'on')
        .map((k) => k.slice(6))
      const perm = b.perm === 'write' ? 'write' : 'read'
      const allBrains = b.all_brains === 'on'
      try {
        const code = await r.db.tx(async (tx) => {
          await stillOpen(tx, who.credential.id)
          return issueCode(tx, r.clock, a, who.accountId, { brainIds, perm, allBrains })
        })
        return back(a.redirectUri, { code, state: a.state, iss: step.iss })
      } catch (err) {
        if (err instanceof OAuthError) return consentPage(r, who, a, q, err.description)
        if (err instanceof AppError && err.status === 401)
          return errorPage(langOf(r), pageWords(langOf(r)).sessionEnded, 401)
        throw err
      }
    },
    { maintenance: 'own' },
  ),
  publicRoute('POST /oauth/token', async (r) => {
    const b = obj(r.body) as Record<string, unknown>
    try {
      if (b.grant_type === 'authorization_code')
        return json(200, await exchangeCode(r.db, r.clock, b), { pragma: 'no-cache' })
      if (b.grant_type === 'refresh_token')
        return json(200, await refreshGrant(r.db, r.clock, b), { pragma: 'no-cache' })
      throw new OAuthError(400, 'unsupported_grant_type', 'Use authorization_code or refresh_token.')
    } catch (err) {
      return oauthError(err)
    }
  }),
  publicRoute('POST /oauth/revoke', async (r) => {
    await revokeByToken(r.db, r.clock, obj(r.body) as Record<string, unknown>)
    return json(200, {})
  }),
]

async function protectedResource(r: PublicReq): Promise<Reply> {
  const iss = await issuer(r.db)
  return json(200, {
    resource: resourceOf(iss),
    authorization_servers: [iss],
    scopes_supported: ['brain:read', 'brain:write'],
    bearer_methods_supported: ['header'],
    resource_name: 'rsc-brain',
  })
}
