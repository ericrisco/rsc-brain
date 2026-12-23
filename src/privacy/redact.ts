// What is never stored (spec B1 «Privacidad», pack rule 1): text the client marks as private, and
// anything shaped like a secret. Applied to every text the server keeps, before anything else looks
// at it (duplicates and request keys compare the redacted text). The original is never kept.
import { KEY_SHAPE } from '../auth/secrets.ts'

export const PRIVATE_MARK = '[private removed]'
export const SECRET_MARK = '[redacted secret]'

type Rule = { name: string; re: RegExp; replace?: string }

// Shapes of real credentials. Each one is narrow enough not to eat ordinary hashes or ids: the
// tests keep a corpus of things that must survive (git SHAs, UUIDs, sha256, base64 ids).
// What a value leaves in its place is not a value: a text may go through here twice, and has to come out the same.
// Every repetition is bounded so no rule can backtrack quadratically on a long text (a 32 000-character
// field is checked in milliseconds; the tests time it).
const RULES: Rule[] = [
  {
    name: 'private-key',
    re: /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g,
  },
  { name: 'anthropic', re: /\bsk-ant-[A-Za-z0-9_-]{20,512}/g },
  { name: 'openai', re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,512}/g },
  { name: 'github', re: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g },
  { name: 'github-pat', re: /\bgithub_pat_[A-Za-z0-9_]{50,255}/g },
  { name: 'gitlab', re: /\bglpat-[A-Za-z0-9_-]{20,255}/g },
  { name: 'slack', re: /\bxox[abposr]-[A-Za-z0-9-]{10,255}/g },
  { name: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: 'google', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: 'stripe', re: /\b[rs]k_(?:live|test)_[0-9A-Za-z]{16,255}/g },
  { name: 'replicate', re: /\br8_[A-Za-z0-9]{30,255}/g },
  { name: 'huggingface', re: /\bhf_[A-Za-z0-9]{30,255}/g },
  { name: 'npm', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { name: 'sendgrid', re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g },
  { name: 'telegram-bot', re: /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/g },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,2048}\.eyJ[A-Za-z0-9_-]{8,4096}\.[A-Za-z0-9_-]{8,2048}/g },
  { name: 'rsc-brain', re: new RegExp(KEY_SHAPE.source, 'g') },
  // user:password@ (or :password@) inside an address keeps the address and loses the password.
  {
    name: 'url-credentials',
    re: /\b([a-z][a-z0-9+.-]{0,30}:\/\/[^\s:@/]{0,256}):([^\s@/]{1,256})@/gi,
    replace: `$1:${SECRET_MARK}@`,
  },
  // Authorization headers and "name = value" assignments keep their name and lose their value, also
  // in JSON ("password": "…") and with prefixes (DB_PASSWORD=…).
  {
    name: 'authorization',
    re: /(["']?\bauthorization["']?\s*[:=]\s*["']?(?:bearer|basic|token)\s+)[A-Za-z0-9._~+/=-]{8,1024}/gi,
    replace: `$1${SECRET_MARK}`,
  },
  {
    name: 'assignment',
    re: /(["']?\b[A-Za-z0-9_.-]{0,40}(?:api[_-]?key|secret[_-]?key|client[_-]?secret|access[_-]?token|auth[_-]?token|refresh[_-]?token|password|passwd|pwd)["']?\s*[:=]\s*)(["']?)(?!\[redacted secret\])[^\s"']{8,512}\2/gi,
    replace: `$1${SECRET_MARK}`,
  },
  // A password said in a sentence ("la contraseña del servidor es hunter2hunter2", "the password is
  // hunter2"): the word, at most five words of subject, a connector (is, es, is set to, ":" or "="), then one
  // value of 6 or more characters (4 when it is quoted) that is not a plain word (it has a digit or a symbol, or it is 12 or more
  // characters long): "the password policy is strict" stays. English and Spanish, any case, with or
  // without the accent.
  {
    name: 'spoken-password',
    re: /((?<![\p{L}\p{N}_])(?:password|passwd|pwd|passphrase|contrase[ñn]a|clave)(?![\p{L}\p{N}_])(?!\s+(?:primaria|for[aá]nea|externa|[uú]nica|de\s+b[uú]squeda|policy|policies)(?![\p{L}\p{N}_]))["']?(?:\s+[\p{L}\p{N}_-]{1,30}){0,5}?\s*(?:(?:is set to|is|es|ser[aá])(?![\p{L}\p{N}_])\s*[:=]?|[:=])\s*["']?)(?!\[redacted secret\])(?:(?<=["'])(?=[^\s"']{3,256}[^\s"'.,;:!?)])|(?=[^\s"']{5,256}[^\s"'.,;:!?)]))(?:(?=[^\s"']*[\d!@#$%^&*+=~?_])|(?=[^\s"']{12}))[^\s"']*[^\s"'.,;:!?)]/giu,
    replace: `$1${SECRET_MARK}`,
  },
]

export type Redacted = { text: string; redactions: number }

// The names of the rules, so a test can require a sample of each one (see mayHoldSecret).
export const RULE_NAMES: readonly string[] = RULES.map((r) => r.name)

// A cheap SQL test that is true of every text redact() would change, and false of most ordinary text, to
// find the rows worth redacting in a large table without reading each one. It must never miss: every token
// rule above matches 15 or more characters of [A-Za-z0-9_-] in a row (the shortest, slack, is "xoxb-" and
// 10 more), except the JWT, which starts with "eyJ"; every other rule has a literal word (private marks and
// keys, "://", "authorization", or a key word of the assignments or of a spoken password: passw, pwd, passphrase, contrase, clave). A new rule must keep this true: the
// tests run a minimal sample of every rule through it.
export function mayHoldSecret(column: string): string {
  return `(${column} ~ '[A-Za-z0-9_-]{15}' OR ${column} ~ 'eyJ'
    OR ${column} ~* '<private|-----begin|://|authorization|key|secret|token|passw|pwd|passphrase|contrase|clave')`
}

function removePrivate(text: string): { text: string; count: number } {
  let count = 0
  let out = text.replace(/<private\b[^>]{0,200}>[\s\S]*?<\/private>/gi, () => {
    count += 1
    return PRIVATE_MARK
  })
  // An opening mark without its closing one hides everything after it: safer than keeping it.
  const open = out.search(/<private\b[^>]{0,200}>/i)
  if (open !== -1) {
    out = `${out.slice(0, open)}${PRIVATE_MARK}`
    count += 1
  }
  return { text: out, count }
}

export function redact(text: string, extra: RegExp[] = []): Redacted {
  const p = removePrivate(text)
  let out = p.text
  let redactions = p.count
  const rules: Rule[] = [...RULES, ...extra.map((re, i) => ({ name: `extra-${i}`, re }))]
  for (const rule of rules) {
    out = out.replace(rule.re, (...args: unknown[]) => {
      redactions += 1
      if (!rule.replace) return SECRET_MARK
      // Expand $1/$2 against this match's groups.
      return rule.replace.replace(/\$(\d)/g, (_, n: string) => String(args[Number(n)] ?? ''))
    })
  }
  return { text: out, redactions }
}

// Redacts several fields at once and adds up the count.
export function redactAll<T extends Record<string, string | string[] | null | undefined>>(
  fields: T,
): { fields: T; redactions: number } {
  let redactions = 0
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(fields)) {
    if (v == null) out[k] = v
    else if (Array.isArray(v)) {
      out[k] = v.map((s) => {
        const r = redact(s)
        redactions += r.redactions
        return r.text
      })
    } else {
      const r = redact(v)
      redactions += r.redactions
      out[k] = r.text
    }
  }
  return { fields: out as T, redactions }
}

// The form two texts are compared in for duplicates: same letters, any case, any spacing.
export function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}
