// The installation as a whole (spec B6 «Admin»: Limits, Backups & system, Branding; plan G3, G4, G14; PR25b).
// Who: the administration. Jobs: set how many requests each key may make; see that the service is healthy
// and which version runs; say where RSC Factory is, so a run's sessions link to it (CA9); name the
// installation, say which address people open, and give it a logo (CA18). Done when: each save says so in words, and the header shows the
// new name and logo at once. Risks: a limit so low the web itself stops (bounded, said beside the field);
// a logo that is a script in disguise (SVG refused here and on the server; the server serves it inert);
// B7 promised as if it were here (said plainly, without buttons that do nothing).
import { useEffect, useRef, useState } from 'preact/hooks'
import type { ApiError } from '../../api/client.ts'
import { useFresh } from '../../api/fresh.ts'
import { api } from '../../api/index.ts'
import { resource } from '../../api/resource.ts'
import {
  addressElsewhere,
  addressKept,
  addressProblem,
  addressWarning,
  factoryProblem,
  localWhen,
  logoProblem,
  progressLabel,
  rateProblem,
} from '../../lib/admin.ts'
import { lastUpdateText, sizeLabel } from '../../lib/backups.ts'
import { ago } from '../../lib/brains.ts'
import { renderMarkdown } from '../../lib/markdown.ts'
import { lastUpdateFor, type UpdateInfo, updateView } from '../../lib/updates.ts'
import { formatNumber } from '../../locale.ts'
import { branding, me } from '../../session.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { Dash } from '../../ui/Dash.tsx'
import { Dialog } from '../../ui/Dialog.tsx'
import { Field } from '../../ui/Field.tsx'
import { ErrorState, FormAlert, Skeleton } from '../../ui/states.tsx'
import { AdminFrame } from './Admin.tsx'
import { BackupsPart, KeyPart } from './Backups.tsx'
import {
  adminDrafts,
  blocked,
  Conflict,
  keepDraft,
  Part,
  PartBody,
  Said,
  useInstallPart,
  useSaid,
} from './parts.tsx'
import { UpdatePart } from './Update.tsx'

const A = T.admin
const PROVIDER_LABELS: Record<string, string> = { openai: 'OpenAI', ollama: 'Ollama' }

function Limits({ account }: { account: string }) {
  const { r, base, pending, error, said, theirs, save, follow } = useInstallPart()
  const [v, setV] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  // Lowering the limit slows every key at once: asked first.
  const [lowering, setLowering] = useState<number | null>(null)
  const commit = (n: number) =>
    void save({ rateLimit: n }).then((done) => {
      if (done) adminDrafts.clear(account, 'rateLimit')
    })
  useEffect(() => {
    if (base && v === null) setV(adminDrafts.get(account, 'rateLimit') ?? String(base.rateLimit))
    else
      follow(
        (x) => String(x.rateLimit),
        (f) => setV((prev) => (prev === null ? prev : f(prev))),
      )
  }, [base])
  return (
    <Part id="limits" title={A.limitsTitle} lead={A.limitsLead} start>
      <PartBody r={r} rows={2} ready={base !== null && v !== null}>
        {base && v !== null ? (
          <form
            class="settings-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              const p = rateProblem(v, base.rateLimitMin, base.rateLimitMax)
              setProblem(p)
              if (p) {
                document.getElementById('rate-limit')?.focus()
                return
              }
              const n = Number(v)
              if (n < base.rateLimit) setLowering(n)
              else commit(n)
            }}
          >
            <FormAlert error={error} />
            {theirs ? (
              <Conflict>
                <p>
                  {A.rateLabel}: <strong>{formatNumber(theirs.rateLimit)}</strong>
                </p>
              </Conflict>
            ) : null}
            <Field
              id="rate-limit"
              label={A.rateLabel}
              hint={A.rateHint(base.rateLimitDefault, base.rateLimitMin, base.rateLimitMax)}
              inputMode="numeric"
              value={v}
              problem={problem}
              onValue={(x) => {
                setV(x)
                keepDraft(account, 'rateLimit', x, String(base.rateLimit))
                said.say(null)
                if (problem) setProblem(null)
              }}
            />
            <Said text={said.said} id="limits-said" focus={said.focus} />
            <div class="actions">
              <Button
                type="submit"
                kind="primary"
                pending={pending}
                pendingLabel={A.saving}
                blocked={blocked()}
              >
                {A.saveLimit}
              </Button>
              <Button
                kind="quiet"
                onClick={() => {
                  const d = String(base.rateLimitDefault)
                  setV(d)
                  keepDraft(account, 'rateLimit', d, String(base.rateLimit))
                  document.getElementById('rate-limit')?.focus()
                }}
              >
                {A.defaultLimit}
              </Button>
            </div>
          </form>
        ) : null}
      </PartBody>
      <Dialog open={lowering !== null} title={A.lowerTitle} onClose={() => setLowering(null)}>
        {base && lowering !== null ? <p>{A.lowerLead(base.rateLimit, lowering)}</p> : null}
        <div class="actions">
          <Button
            kind="primary"
            blocked={blocked()}
            onClick={() => {
              const n = lowering
              setLowering(null)
              if (n !== null) commit(n)
            }}
          >
            {A.lower}
          </Button>
          <Button kind="quiet" onClick={() => setLowering(null)}>
            {A.keepLimit}
          </Button>
        </div>
      </Dialog>
    </Part>
  )
}

export function AdminLimits() {
  return <AdminFrame>{(who) => <Limits account={who.account.id} />}</AdminFrame>
}

type System = {
  version: string
  startedAt: string
  database: { ok: boolean; migration: string | null }
  meaning: { enabled: boolean; provider: string | null; progress: { done: number; total: number } | null }
  streams: { open: number; max: number }
  mail: { configured: boolean; lastFailureAt: string | null }
  disk?: { backupsFree: number | null; databaseBytes: number }
  maintenance?: { until: string; reason: string } | null
  keyId?: string | null
  release?: {
    installed: string
    latest: string | null
    notes: string | null
    checkedAt: string | null
    error: 'no_access' | 'network' | 'none' | null
    lastAttemptAt: string | null
    newer: boolean
    ahead: boolean
  }
  update?: UpdateInfo
}
export const systemResource = () => resource<System>('admin:system', () => api.call<System>('system'))

function Service() {
  const r = systemResource()
  useFresh(r)
  const s = r.data.value
  return (
    <Part id="service" title={A.service}>
      {!s ? (
        r.error.value ? (
          <ErrorState error={r.error.value} onRetry={() => void r.reload()} focus={false} />
        ) : (
          <Skeleton rows={3} />
        )
      ) : (
        <>
          <dl class="facts">
            <dt>{A.version}</dt>
            <dd class="mono">{s.version}</dd>
            <dt>{A.running}</dt>
            <dd>{T.date(s.startedAt)}</dd>
            <dt>{A.database}</dt>
            <dd>{A.dbOk(s.database.migration)}</dd>
            <dt>{A.streams}</dt>
            <dd>{A.streamsOpen(s.streams.open, s.streams.max)}</dd>
            <dt>{A.meaningState}</dt>
            <dd>
              {s.meaning.enabled
                ? `${A.meaningOn(PROVIDER_LABELS[s.meaning.provider ?? ''] ?? s.meaning.provider ?? '', null)} ${s.meaning.progress ? progressLabel(s.meaning.progress) : ''}`
                : A.meaningOff}
            </dd>
            <dt>{A.email}</dt>
            <dd>{A.mailState(s.mail.configured, s.mail.lastFailureAt ? ago(s.mail.lastFailureAt) : null)}</dd>
            {s.disk ? (
              <>
                <dt>{A.databaseSize}</dt>
                <dd>{sizeLabel(s.disk.databaseBytes)}</dd>
              </>
            ) : null}
            {s.maintenance !== undefined ? (
              <>
                <dt>{A.maintenanceState}</dt>
                <dd>
                  {s.maintenance
                    ? A.maintenanceOn(localWhen(s.maintenance.until), s.maintenance.reason)
                    : A.maintenanceOff}
                </dd>
              </>
            ) : null}
          </dl>
          {s.release ? <Release r={s.release} update={s.update} reload={() => void r.reload()} /> : null}
          <div class="actions">
            <Button
              kind="quiet"
              pending={r.loading.value}
              pendingLabel={T.states.pending}
              onClick={() => void r.reload()}
            >
              {A.refresh}
            </Button>
          </div>
        </>
      )}
    </Part>
  )
}

function Factory({ account }: { account: string }) {
  const { r, base, pending, error, said, theirs, save, follow } = useInstallPart()
  const [v, setV] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    if (base && v === null) setV(adminDrafts.get(account, 'factoryUrl') ?? base.factoryUrl ?? '')
    else
      follow(
        (x) => x.factoryUrl ?? '',
        (f) => setV((prev) => (prev === null ? prev : f(prev))),
      )
  }, [base])
  return (
    <Part id="factory" title={A.factory} lead={A.factoryLead}>
      <PartBody r={r} rows={2} ready={base !== null && v !== null}>
        {base && v !== null ? (
          <form
            class="settings-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              const p = factoryProblem(v)
              setProblem(p)
              if (p) {
                document.getElementById('factory-url')?.focus()
                return
              }
              void save({ factoryUrl: v }).then((done) => {
                if (done) adminDrafts.clear(account, 'factoryUrl')
              })
            }}
          >
            <FormAlert error={error} />
            {theirs ? (
              <Conflict>
                <p>
                  {A.factoryLabel}: <strong>{theirs.factoryUrl ?? <Dash />}</strong>
                </p>
              </Conflict>
            ) : null}
            <Field
              id="factory-url"
              label={A.factoryLabel}
              hint={A.factoryHint}
              type="url"
              inputMode="url"
              autoComplete="off"
              spellcheck={false}
              value={v}
              problem={problem}
              onValue={(x) => {
                setV(x)
                keepDraft(account, 'factoryUrl', x, base.factoryUrl ?? '')
                said.say(null)
                if (problem) setProblem(null)
              }}
            />
            <Said text={said.said} id="factory-said" focus={said.focus} />
            <div class="actions">
              <Button
                type="submit"
                kind="secondary"
                pending={pending}
                pendingLabel={A.saving}
                blocked={blocked()}
              >
                {A.saveFactory}
              </Button>
            </div>
          </form>
        ) : null}
      </PartBody>
    </Part>
  )
}

// The version running against what is published (rsc-updates §0, §3.9). A newer one it knows is always said; apart
// from that, a check that failed is said as failed, and never as up to date (CA29b).
export function Release({
  r,
  update,
  reload,
  page = false,
}: {
  r: NonNullable<System['release']>
  update: UpdateInfo | undefined
  reload: () => void
  // On its own page the title is the page's, the button is the main one and comes first, and what changes is read under it.
  page?: boolean
}) {
  const view = updateView(r, update, new Date())
  const last = lastUpdateFor(r.installed, update?.last)
  const failed = !r.newer && r.error !== null && r.error !== 'none'
  // After a failure, when it was tried; otherwise when it last had an answer.
  const when = failed ? (r.lastAttemptAt ?? r.checkedAt) : (r.checkedAt ?? r.lastAttemptAt)
  const state = r.newer
    ? 'newer'
    : r.error === 'none'
      ? 'none'
      : failed
        ? 'failed'
        : r.ahead
          ? 'ahead'
          : r.latest
            ? 'newest'
            : 'not-checked'
  return (
    <div class="release" data-state={state}>
      {page ? null : <h3 class="part-title">{A.release}</h3>}
      {state === 'newer' && r.latest ? (
        <p>
          <strong>{A.releaseNewer(r.installed, r.latest)}</strong>
        </p>
      ) : state === 'none' ? (
        <>
          <p>{A.releaseRunning(r.installed)}</p>
          <p>
            <strong>{A.releaseNone}</strong>
          </p>
        </>
      ) : state === 'failed' ? (
        <>
          <p>{A.releaseRunning(r.installed)}</p>
          <p>
            <strong>{A.releaseCouldNot}</strong>
          </p>
          <p class="meta">{r.error === 'no_access' ? A.releaseNoAccess : A.releaseNoAnswer}</p>
          <p class="meta">
            <code>rsc-brain.sh update --check</code>
          </p>
        </>
      ) : state === 'ahead' && r.latest ? (
        <p>{A.releaseAhead(r.installed, r.latest)}</p>
      ) : state === 'newest' ? (
        <p>{A.releaseNewest(r.installed)}</p>
      ) : (
        <>
          <p>{A.releaseNotChecked(r.installed)}</p>
          <p class="meta">{A.releaseNotCheckedHow}</p>
          <p class="meta">
            <code>rsc-brain.sh update --check</code>
          </p>
        </>
      )}
      {when ? (
        <p class="meta">
          {r.checkedAt && !failed
            ? A.releaseChecked(ago(when) ?? localWhen(when))
            : A.releaseTried(ago(when) ?? localWhen(when))}
        </p>
      ) : null}
      {state === 'newer' && r.latest ? (
        <>
          {r.notes && !page ? (
            <details>
              <summary>{A.releaseNotes(r.latest)}</summary>
              <pre class="notes">{r.notes}</pre>
            </details>
          ) : null}
          {view.kind === 'terminal' ? <p class="meta">{A.releaseHow}</p> : null}
        </>
      ) : null}
      <UpdatePart view={view} reload={reload} main={page} />
      {last ? <p class="meta">{lastUpdateText({ ...last, log: null })}</p> : null}
      {page && state === 'newer' && r.latest && r.notes ? (
        <>
          <h2 class="part-title">{A.releaseNotes(r.latest)}</h2>
          {/* The notes are the repository's, in English: read with the renderer of the wiki, which lets no HTML in. */}
          <div
            class="prose release-notes"
            lang="en"
            dangerouslySetInnerHTML={{ __html: renderMarkdown(r.notes, { slug: '', links: [] }) }}
          />
        </>
      ) : null}
    </div>
  )
}

export function AdminSystem() {
  const sys = systemResource()
  useFresh(sys)
  return (
    <AdminFrame>
      {(who) => (
        <div class="settings-parts">
          <BackupsPart freeBytes={sys.data.value?.disk?.backupsFree} />
          <KeyPart keyId={sys.data.value?.keyId} />
          <Service />
          <Factory account={who.account.id} />
        </div>
      )}
    </AdminFrame>
  )
}

function Name({ account }: { account: string }) {
  const { r, base, pending, error, said, theirs, save, follow } = useInstallPart()
  const [v, setV] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    if (base && v === null) setV(adminDrafts.get(account, 'name') ?? base.name)
    else
      follow(
        (x) => x.name,
        (f) => setV((prev) => (prev === null ? prev : f(prev))),
      )
  }, [base])
  return (
    <Part id="name" title={A.nameTitle} lead={A.nameLead} start>
      <PartBody r={r} rows={2} ready={base !== null && v !== null}>
        {base && v !== null ? (
          <form
            class="settings-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              const n = v.trim()
              const p = !n || n.length > 80 ? A.needName_ : null
              setProblem(p)
              if (p) {
                document.getElementById('install-name')?.focus()
                return
              }
              void save({ name: v }).then((done) => {
                // Saved or not (another administrator's name came back), the header shows the name there is now.
                void branding().reload()
                if (!done) return
                adminDrafts.clear(account, 'name')
                void me().reload()
              })
            }}
          >
            <FormAlert error={error} />
            {theirs ? (
              <Conflict>
                <p>
                  {A.nameLabel}: <strong>{theirs.name}</strong>
                </p>
              </Conflict>
            ) : null}
            <Field
              id="install-name"
              label={A.nameLabel}
              hint={A.nameHint_}
              maxLength={80}
              value={v}
              problem={problem}
              onValue={(x) => {
                setV(x)
                keepDraft(account, 'name', x, base.name)
                said.say(null)
                if (problem) setProblem(null)
              }}
            />
            <Said text={said.said} id="name-said" focus={said.focus} />
            <div class="actions">
              <Button
                type="submit"
                kind="primary"
                pending={pending}
                pendingLabel={A.saving}
                blocked={blocked()}
              >
                {A.saveName}
              </Button>
            </div>
          </form>
        ) : null}
      </PartBody>
    </Part>
  )
}

// The address people open. Every link is made with it, so what a change brings is read before it is saved; and whoever
// opened the page at another one is told, with a button to use that one. Nothing here calls the new address.
function Address({ account }: { account: string }) {
  const { r, base, pending, error, said, theirs, save, follow } = useInstallPart()
  const [v, setV] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  // The address asked about, as it would be kept.
  const [asking, setAsking] = useState<string | null>(null)
  const here = location.origin
  useEffect(() => {
    if (base && v === null) setV(adminDrafts.get(account, 'publicUrl') ?? base.publicUrl ?? '')
    else
      follow(
        (x) => x.publicUrl ?? '',
        (f) => setV((prev) => (prev === null ? prev : f(prev))),
      )
  }, [base])
  const type = (x: string) => {
    setV(x)
    keepDraft(account, 'publicUrl', x, base?.publicUrl ?? '')
    said.say(null)
    setProblem(null)
  }
  const commit = (address: string) =>
    void save({ publicUrl: address }).then((done) => {
      if (!done) return
      setV(done.publicUrl ?? '')
      adminDrafts.clear(account, 'publicUrl')
      // Whether invitation links open for others is said on other screens.
      void branding().reload()
    })
  const warning = asking ? addressWarning(asking) : null
  return (
    <Part id="address" title={A.siteTitle} lead={A.siteLead}>
      <PartBody r={r} rows={2} ready={base !== null && v !== null}>
        {base && v !== null ? (
          <form
            class="settings-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              const p = addressProblem(v)
              setProblem(p)
              if (p) {
                document.getElementById('public-address')?.focus()
                return
              }
              const next = addressKept(v)
              if (next === base.publicUrl) commit(next)
              else setAsking(next)
            }}
          >
            {addressElsewhere(base.publicUrl, here) ? (
              <div class="alert warn breaks" role="note">
                <p>{base.publicUrl ? A.siteOther(here, base.publicUrl) : A.siteNone(here)}</p>
                <div class="actions">
                  <Button
                    blocked={blocked()}
                    onClick={() => {
                      type(here)
                      setAsking(here)
                    }}
                  >
                    {A.siteUse(here)}
                  </Button>
                </div>
              </div>
            ) : null}
            <FormAlert error={error} />
            {theirs ? (
              <Conflict>
                <p class="breaks">
                  {A.siteLabel}: <strong>{theirs.publicUrl ?? <Dash />}</strong>
                </p>
              </Conflict>
            ) : null}
            <Field
              id="public-address"
              label={A.siteLabel}
              hint={A.siteHint}
              type="url"
              inputMode="url"
              autoComplete="off"
              autocapitalize="none"
              spellcheck={false}
              value={v}
              problem={problem}
              onValue={type}
            />
            <Said text={said.said} id="address-said" focus={said.focus} />
            <div class="actions">
              <Button
                type="submit"
                kind="secondary"
                pending={pending}
                pendingLabel={A.saving}
                blocked={blocked()}
              >
                {A.saveSite}
              </Button>
            </div>
          </form>
        ) : null}
      </PartBody>
      <Dialog open={asking !== null} title={A.siteAsk} onClose={() => setAsking(null)}>
        {asking ? (
          <>
            <p class="breaks">
              {A.siteTo} <strong>{asking}</strong>
            </p>
            {warning ? (
              <p class="alert warn" role="note">
                {warning}
              </p>
            ) : null}
            <div class="what-happens">
              <p>{A.siteWhat}</p>
              <ul class="plain-list">
                <li>{A.siteLinks}</li>
                <li>{A.siteSent}</li>
                <li>{A.siteAgents}</li>
                <li>{A.siteSessions}</li>
              </ul>
            </div>
            {asking === here ? null : (
              <p class="breaks">
                {A.siteTry}{' '}
                <a href={asking} target="_blank" rel="noopener noreferrer">
                  {A.siteOpen(asking)}
                </a>
              </p>
            )}
          </>
        ) : null}
        <div class="actions">
          <Button
            kind="primary"
            blocked={blocked()}
            onClick={() => {
              const next = asking
              setAsking(null)
              if (next) commit(next)
            }}
          >
            {A.saveSite}
          </Button>
          <Button kind="quiet" onClick={() => setAsking(null)}>
            {A.siteKeep}
          </Button>
        </div>
      </Dialog>
    </Part>
  )
}

const readAsBase64 = (f: File) =>
  new Promise<string>((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(String(fr.result).replace(/^data:[^,]*,/, ''))
    fr.onerror = () => reject(fr.error)
    fr.readAsDataURL(f)
  })

function Logo() {
  const b = branding()
  useFresh(b)
  const current = b.data.value?.logo ?? null
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [asking, setAsking] = useState(false)
  const said = useSaid()
  const input = useRef<HTMLInputElement>(null)
  // The chosen image is shown from memory; its address is let go when replaced or left.
  useEffect(() => {
    if (!file) return setPreview(null)
    const url = URL.createObjectURL(file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  const clearChoice = () => {
    setFile(null)
    if (input.current) input.current.value = ''
  }
  return (
    <Part id="logo" title={A.logo} lead={A.logoLead}>
      {!b.data.value ? (
        b.error.value ? (
          <ErrorState error={b.error.value} onRetry={() => void b.reload()} focus={false} />
        ) : (
          <Skeleton rows={2} />
        )
      ) : (
        <div class="settings-form">
          <FormAlert error={error} />
          {current ? (
            <p class="logo-current">
              <img src={current.url} alt={A.currentLogo} />
            </p>
          ) : (
            <p class="meta">{A.noLogo}</p>
          )}
          <div class="field">
            <label for="logo-file">{A.chooseLogo}</label>
            <span class="hint" id="logo-file-hint">
              {A.logoFileHint}
            </span>
            <input
              ref={input}
              id="logo-file"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-describedby={`logo-file-hint${problem ? ' logo-file-problem' : ''}`}
              aria-invalid={problem ? 'true' : undefined}
              onChange={(e) => {
                const f = e.currentTarget.files?.[0] ?? null
                said.say(null)
                setError(null)
                if (!f) return clearChoice()
                const p = logoProblem(f)
                setProblem(p)
                setFile(p ? null : f)
              }}
            />
            {problem ? (
              <span class="problem" id="logo-file-problem">
                {problem}
              </span>
            ) : null}
          </div>
          {file && preview ? (
            <div class="logo-chosen">
              <img src={preview} alt={A.chosenLogo} />
              <div class="actions">
                <Button
                  kind="primary"
                  pending={pending}
                  pendingLabel={A.uploading}
                  blocked={blocked()}
                  onClick={async () => {
                    setPending(true)
                    setError(null)
                    try {
                      await api.call('uploadLogo', {
                        body: { contentType: file.type, data: await readAsBase64(file) },
                      })
                      clearChoice()
                      await b.reload()
                      said.say(A.uploaded, true)
                    } catch (e) {
                      setError(e as ApiError)
                    } finally {
                      setPending(false)
                    }
                  }}
                >
                  {A.upload}
                </Button>
                <Button
                  kind="quiet"
                  onClick={() => {
                    clearChoice()
                    input.current?.focus()
                  }}
                >
                  {T.settings.cancel}
                </Button>
              </div>
            </div>
          ) : null}
          <Said text={said.said} id="logo-said" focus={said.focus} />
          {current ? (
            <div class="actions">
              <Button kind="quiet" blocked={blocked()} onClick={() => setAsking(true)}>
                {A.removeLogo}
              </Button>
            </div>
          ) : null}
        </div>
      )}
      <Dialog open={asking} title={A.removeLogoTitle} onClose={() => setAsking(false)}>
        <p>{A.removeLogoLead}</p>
        <FormAlert error={error} />
        <div class="actions">
          <Button
            kind="danger"
            pending={pending}
            pendingLabel={T.states.pending}
            blocked={blocked()}
            onClick={async () => {
              setPending(true)
              setError(null)
              try {
                await api.call('removeLogo')
                setAsking(false)
                await b.reload()
                said.say(A.logoRemoved, true)
              } catch (e) {
                setError(e as ApiError)
              } finally {
                setPending(false)
              }
            }}
          >
            {A.removeLogo}
          </Button>
          <Button kind="quiet" onClick={() => setAsking(false)}>
            {A.keepLogo}
          </Button>
        </div>
      </Dialog>
    </Part>
  )
}

export function AdminBranding() {
  return (
    <AdminFrame>
      {(who) => (
        <div class="settings-parts">
          <Name account={who.account.id} />
          <Address account={who.account.id} />
          <Logo />
        </div>
      )}
    </AdminFrame>
  )
}
