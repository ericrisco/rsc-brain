// A brain's settings (spec B6 «Settings de un cerebro», plan T046; PR25a). Who: its curators (and, for
// deleting it, the administration). Jobs: link the repositories agents find it by; write the compile guide
// and the usage note, or go back to the default; leave it out of meaning search; set how long entries last and
// the health thresholds; archive it or bring it back. Done when: each part says it is saved, in words. Risks: two curators saving at once (each part sends only the fields it
// changed, each with the value it read: a field someone changed since is refused, the other's value is
// shown and what was typed stays; other fields are never touched); archiving by mistake (asked first,
// with what stops). Who may do what is the server's (B4); this screen only offers it to whoever may.
//
// Five tabs, one job each, each its own address: Agents (what agents find and read: repositories, guide, usage
// note, meaning search), Memory, Health (its thresholds, and Sleep), Import and export, Archive. On a phone each fits in about
// two screens. Who is in the brain is not a setting: it has its own section (Members.tsx).
import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { useLocation } from 'preact-iso'
import type { ApiError } from '../api/client.ts'
import { useFresh } from '../api/fresh.ts'
import { api } from '../api/index.ts'
import { invalidate, resource } from '../api/resource.ts'
import { ago } from '../lib/brains.ts'
import { type ExportFormat, exportAsk, sizeLabel } from '../lib/exporting.ts'
import { fileProblem, type ImportReport, importAsk, importDone, whyText } from '../lib/importing.ts'
import { focusOnArrival } from '../lib/screen.ts'
import {
  fieldDrafts,
  lifetimeBack,
  lifetimeOf,
  lifetimeOrder,
  lifetimeShare,
  repoKey,
  type SettingsRead,
  SLEEP_LIMITS,
  type SleepLimit,
  settingsSave,
  sleepProblems,
  THRESHOLDS,
  type ThresholdName,
  textDrafts,
  thresholdProblems,
} from '../lib/settings.ts'
import { justDeleted, me, online } from '../session.ts'
import { T } from '../text.ts'
import { Button } from '../ui/Button.tsx'
import { Dash } from '../ui/Dash.tsx'
import { Dialog } from '../ui/Dialog.tsx'
import { Field } from '../ui/Field.tsx'
import { Icon, type IconName } from '../ui/icons.tsx'
import { writeBlocked } from '../ui/state.ts'
import { ErrorState, FormAlert, Skeleton } from '../ui/states.tsx'
import { TextArea } from '../ui/TextArea.tsx'
import { brainResource, overviewResource } from './Brain.tsx'
import { curatorNames } from './journal/data.ts'
import { settingsResource, useArrival } from './sleep/data.ts'
import { SleepKeeper } from './sleep/Settings.tsx'

const S = T.settings

type Settings = SettingsRead
type Repo = { repo: string; linkedAt: string }
type BrainInfo = { slug: string; name: string; role: string; status: string }
export type SettingsTab = 'agents' | 'memory' | 'health' | 'import' | 'archive'

const reposResource = (slug: string) =>
  resource<{ repos: Repo[] }>(`brain:${slug}:repos`, () =>
    api.call<{ repos: Repo[] }>('repos', { path: { slug } }),
  )

const blocked = () => writeBlocked({ online: online.value, pending: false })

// A part of the page: a region named by its heading.
function Part({
  id,
  title,
  lead,
  children,
}: {
  id: string
  title: string
  lead?: string
  children: ComponentChildren
}) {
  return (
    <section class="settings-part" aria-labelledby={`${id}-title`}>
      {/* data-start: on a move between tabs the screen's own focus goes to the first part's heading. */}
      <div class="part-label">
        <h2 id={`${id}-title`} class="part-heading" tabIndex={-1} data-start>
          {title}
        </h2>
        {lead ? <p class="muted">{lead}</p> : null}
      </div>
      <div class="part-body">{children}</div>
    </section>
  )
}

// What a part says once done; announced, in words. `focus` bumps to take the keyboard there once drawn
// (the control pressed may be gone or changed), so it never falls to the page.
function Said({ text, id, focus = 0 }: { text: string | null; id: string; focus?: number }) {
  useEffect(() => {
    if (focus) document.getElementById(id)?.focus()
  }, [focus])
  return (
    <p class="said ok" role="status" id={id} tabIndex={-1}>
      {text}
    </p>
  )
}

function useSaid(): { said: string | null; focus: number; say: (t: string | null, take?: boolean) => void } {
  const [said, setSaid] = useState<string | null>(null)
  const [focus, setFocus] = useState(0)
  return {
    said,
    focus,
    say: (t, take = false) => {
      setSaid(t)
      if (take && t) setFocus((n) => n + 1)
    },
  }
}

function Repositories({ brain, archived }: { brain: BrainInfo; archived: boolean }) {
  const r = reposResource(brain.slug)
  const [text, setText] = useState('')
  const [tried, setTried] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [pending, setPending] = useState(false)
  const said = useSaid()
  const [asking, setAsking] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const key = repoKey(text)
  const t = text.trim()
  const verdict = !t ? null : key ? S.matches(key) : /^(\/|~|[a-z]:\\)/i.test(t) ? S.folder : S.notRepo
  const list = r.data.value?.repos
  useEffect(() => {
    if (asking) document.getElementById('unlink-yes')?.focus()
  }, [asking])

  const link = async (e: Event) => {
    e.preventDefault()
    if (pending || !online.value || archived) return
    setTried(true)
    setError(null)
    said.say(null)
    if (!key) {
      document.getElementById('repo-address')?.focus()
      return
    }
    setPending(true)
    try {
      const out = await api.call<{ repo: string }>('linkRepo', {
        path: { slug: brain.slug },
        body: { repo: text },
      })
      setText('')
      setTried(false)
      await r.reload()
      said.say(S.linked(out.repo))
    } catch (err) {
      setError(err as ApiError)
    } finally {
      setPending(false)
    }
  }
  const unlink = async (repo: string) => {
    setBusy(repo)
    setError(null)
    try {
      await api.call('unlinkRepo', { path: { slug: brain.slug }, body: { repo } })
      setAsking(null)
      await r.reload()
      said.say(S.unlinked(repo), true)
    } catch (err) {
      setError(err as ApiError)
    } finally {
      setBusy(null)
    }
  }
  return (
    <Part id="repos" title={S.repos} lead={S.reposLead}>
      <p class="muted small" data-hint="no-remote">
        {S.noRemote(brain.slug)}
      </p>
      <Said text={said.said} id="repos-said" focus={said.focus} />
      {!list ? (
        r.error.value ? (
          <ErrorState error={r.error.value} onRetry={() => void r.reload()} focus={false} />
        ) : (
          <Skeleton rows={1} />
        )
      ) : list.length === 0 ? (
        <p class="quiet-empty" data-state="empty">
          {S.noRepos}
        </p>
      ) : (
        <ul class="list">
          {list.map((x) => (
            <li key={x.repo} class="with-actions">
              <div>
                <p class="list-title mono wrap">{x.repo}</p>
                <p class="meta">{S.linkedOn(ago(x.linkedAt) ?? T.date(x.linkedAt))}</p>
              </div>
              {asking === x.repo ? (
                <div class="confirm">
                  <p>{S.unlinkLead}</p>
                  <div class="actions">
                    <Button
                      id="unlink-yes"
                      kind="primary"
                      pending={busy === x.repo}
                      pendingLabel={T.states.pending}
                      blocked={blocked()}
                      onClick={() => void unlink(x.repo)}
                    >
                      {S.unlinkConfirm}
                    </Button>
                    <Button kind="quiet" onClick={() => setAsking(null)}>
                      {S.keep}
                    </Button>
                  </div>
                </div>
              ) : (
                <div class="actions">
                  <Button blocked={blocked()} aria-label={S.unlink(x.repo)} onClick={() => setAsking(x.repo)}>
                    {S.unlinkShort}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <form class="settings-form" aria-label={S.link} onSubmit={link} noValidate>
        {archived ? <p class="note">{S.archivedRepos}</p> : null}
        <FormAlert error={error} />
        <Field
          id="repo-address"
          label={S.repo}
          hint={S.repoHint}
          value={text}
          autocomplete="off"
          autocapitalize="off"
          spellcheck={false}
          problem={tried && !key ? verdict : null}
          note={tried && !key ? null : verdict}
          onValue={(v) => {
            setText(v)
            setTried(false)
          }}
        />
        <div class="actions">
          <Button
            type="submit"
            pending={pending}
            pendingLabel={S.linking}
            blocked={archived ? S.archivedRepos : blocked()}
          >
            {S.link}
          </Button>
        </div>
      </form>
    </Part>
  )
}

// A part of the settings: its own base (what its fields were when it read them), so a save sends only
// what it changed on top of what it saw, whatever other parts saved meanwhile. A conflict brings the
// current values, which become its base; what the person typed stays in the fields.
function usePart(slug: string) {
  const r = settingsResource(slug)
  const [base, setBase] = useState<Settings | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const said = useSaid()
  const [theirs, setTheirs] = useState<Settings | null>(null)
  // The base the fields were filled from: a field still showing it follows a new base (theirs after a
  // conflict, or what a save returned); a field the person changed keeps what they typed.
  const was = useRef<Settings | null>(null)
  // Read again when a tab opens (it may have changed meanwhile); the part starts from that fresh read.
  useFresh(r)
  useEffect(() => {
    if (r.data.value && !base && !r.loading.value) setBase(r.data.value)
  }, [r.data.value, r.loading.value])
  const save = async (edit: Parameters<typeof settingsSave>[1]): Promise<Settings | null> => {
    if (pending || !online.value || !base) return null
    // Always asked, even with nothing changed here: the server compares what this part shows.
    const body = settingsSave(base, edit)
    setError(null)
    setPending(true)
    said.say(null)
    try {
      const fresh = await api.call<Settings & { unchanged?: boolean }>('saveWikiSettings', {
        path: { slug },
        body,
      })
      r.data.value = fresh
      was.current = base
      setBase(fresh)
      setTheirs(null)
      said.say(fresh.unchanged ? S.nothing : S.saved)
      return fresh
    } catch (e) {
      const a = e as ApiError
      if (a.code === 'settings_changed' && a.current && typeof a.current === 'object') {
        const now = a.current as Settings
        r.data.value = now
        was.current = base
        setBase(now)
        setTheirs(now)
      } else setError(a)
      return null
    } finally {
      setPending(false)
    }
  }
  // Applied to the field's latest value, not the one of the last paint: what is typed meanwhile is kept.
  const follow = <K,>(field: (x: Settings) => K, set: (f: (prev: K) => K) => void) => {
    const before = was.current
    if (!before || !base || before === base) return
    const old = field(before)
    const now = field(base)
    set((prev) => (prev === old ? now : prev))
  }

  // Nothing of the last try is left to say: what was typed was discarded, or it is what the others saved.
  const settle = () => {
    setTheirs(null)
    setError(null)
  }

  return { r, base, pending, error, said, theirs, save, follow, settle }
}

function Conflict({ children }: { children?: ComponentChildren }) {
  return (
    <>
      <FormAlert error={{ message: S.changedTitle, howToProceed: S.changedHow }} />
      {children ? (
        <div class="theirs">
          <p class="meta">{S.theirs}</p>
          {children}
        </div>
      ) : null}
    </>
  )
}

// A part shows its fields only once its base is read: never an empty box to type in while the settings
// are on their way (the last known values come back with the read).
function PartBody({
  r,
  rows,
  ready,
  children,
}: {
  r: ReturnType<typeof settingsResource>
  rows: number
  ready: boolean
  children: ComponentChildren
}) {
  if (ready) return <>{children}</>
  if (r.data.value) return <Skeleton rows={rows} />
  return r.error.value ? (
    <ErrorState error={r.error.value} onRetry={() => void r.reload()} focus={false} />
  ) : (
    <Skeleton rows={rows} />
  )
}

// A text of the brain (the compile guide or the usage note): the default beside it, «reset to default»,
// one Save, a draft in this tab's memory per person and brain, and a conflict that keeps what was typed.
// The guide is long: it is folded until the person opens it.
function TextPart({
  slug,
  archived,
  account,
  part,
}: {
  slug: string
  archived: boolean
  account: string
  part: 'guide' | 'usage'
}) {
  const guide = part === 'guide'
  const { r, base, pending, error, said, theirs, save, follow } = usePart(slug)
  const [text, setText] = useState<string | null>(null)
  // The person set this text (typed it, or reset it to the default) even if it reads as the old base:
  // it is theirs, and a new base never replaces it.
  const chose = useRef(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [open, setOpen] = useState(!guide || textDrafts.get(account, slug, part) !== undefined)
  const max = guide ? 20_000 : 2000
  const current = base ? (guide ? base.guide : base.usageNote) : ''
  const fallback = base ? (guide ? base.guideDefault : base.usageNoteDefault) : ''
  // The field starts from the brain's text, or from what this person typed and did not save.
  useEffect(() => {
    if (base && text === null) setText(textDrafts.get(account, slug, part) ?? current)
    else if (!chose.current)
      follow(
        (x) => (guide ? x.guide : x.usageNote),
        (f) => setText((prev) => (prev === null ? prev : f(prev))),
      )
  }, [base])
  useEffect(() => {
    if (open && guide && text !== null) document.getElementById(`${part}-text`)?.focus()
  }, [open])
  const id = `${part}-text`
  const value = text ?? ''
  const isDefault = base ? (guide ? !base.customGuide : base.usageNote === base.usageNoteDefault) : true
  const label = guide ? S.guide : S.usage
  const submit = async (e: Event) => {
    e.preventDefault()
    if (value.trim().length > max) {
      setProblem(S.tooLong(max))
      document.getElementById(id)?.focus()
      return
    }
    const fresh = await save(guide ? { guide: value } : { usageNote: value })
    if (fresh) {
      chose.current = false
      textDrafts.clear(account, slug, part)
      setText(guide ? fresh.guide : fresh.usageNote)
    }
  }
  const hint =
    !value.trim() && guide
      ? S.emptyGuide
      : guide
        ? S.chars(value.length, max)
        : `${S.usageHint} ${S.chars(value.length, max)}`
  return (
    <Part id={part} title={label} lead={guide ? S.guideLead : S.usageLead}>
      <PartBody r={r} rows={guide ? 2 : 3} ready={base !== null}>
        <p class="meta">
          <span class={`tag ${isDefault ? '' : 'ok'}`}>{isDefault ? S.isDefault : S.isCustom}</span>
        </p>
        {!open ? (
          <>
            <pre class="command folded">
              <code>{current.split('\n').slice(0, 3).join('\n')}</code>
            </pre>
            <div class="actions">
              <Button onClick={() => setOpen(true)}>{S.editGuide}</Button>
            </div>
          </>
        ) : (
          <form class="settings-form" onSubmit={submit} noValidate>
            {archived ? <p class="note">{S.archivedNote}</p> : null}
            <FormAlert error={error} />
            {theirs ? (
              <Conflict>
                <pre class="command">
                  <code>{(guide ? theirs.guide : theirs.usageNote) || <Dash />}</code>
                </pre>
              </Conflict>
            ) : null}
            <TextArea
              id={id}
              label={label}
              hint={hint}
              rows={guide ? 12 : 4}
              value={value}
              problem={problem}
              onValue={(v) => {
                chose.current = true
                setText(v)
                said.say(null)
                setProblem(null)
                if (v === current) textDrafts.clear(account, slug, part)
                else textDrafts.set(account, slug, part, v)
              }}
            />
            <Said text={said.said} id={`${part}-said`} focus={said.focus} />
            <div class="actions">
              <Button
                type="submit"
                kind="primary"
                pending={pending}
                pendingLabel={S.saving}
                blocked={archived ? S.archivedNote : blocked()}
              >
                {guide ? S.saveGuide : S.saveNote}
              </Button>
              <Button
                kind="quiet"
                blocked={archived ? S.archivedNote : null}
                onClick={() => {
                  chose.current = true
                  setText(fallback)
                  if (fallback === current) textDrafts.clear(account, slug, part)
                  else textDrafts.set(account, slug, part, fallback)
                  said.say(S.resetNote)
                  document.getElementById(id)?.focus()
                }}
              >
                {S.resetDefault}
              </Button>
            </div>
            {guide && base ? (
              <details class="default-text">
                <summary class="default-summary">{S.showDefault}</summary>
                <pre class="command">
                  <code>{base.guideDefault}</code>
                </pre>
              </details>
            ) : null}
          </form>
        )}
      </PartBody>
    </Part>
  )
}

function Meaning({ slug, archived, account }: { slug: string; archived: boolean; account: string }) {
  const { r, base, pending, error, said, theirs, save, follow } = usePart(slug)
  const [out, setOut] = useState<boolean | null>(null)
  useEffect(() => {
    const kept = fieldDrafts.get(account, slug, 'meaningExcluded')
    if (base && out === null) setOut(kept === undefined ? base.meaningExcluded : kept === 'true')
    else
      follow(
        (x) => x.meaningExcluded,
        (f) => setOut((prev) => (prev === null ? prev : f(prev))),
      )
  }, [base])
  return (
    <Part id="meaning" title={S.meaning} lead={S.meaningLead}>
      <PartBody r={r} rows={1} ready={base !== null}>
        <form
          class="settings-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void save({ meaningExcluded: out === true }).then((done) => {
              if (done) fieldDrafts.clear(account, slug, 'meaningExcluded')
            })
          }}
        >
          {archived ? <p class="note">{S.archivedNote}</p> : null}
          <FormAlert error={error} />
          {theirs ? (
            <Conflict>
              <p>{theirs.meaningExcluded ? S.theirsOut : S.theirsIn}</p>
            </Conflict>
          ) : null}
          <div class="pick">
            <input
              type="checkbox"
              id="meaning-out"
              checked={out === true}
              aria-describedby="meaning-out-hint"
              onChange={(e) => {
                const on = e.currentTarget.checked
                setOut(on)
                said.say(null)
                if (base && on === base.meaningExcluded) fieldDrafts.clear(account, slug, 'meaningExcluded')
                else fieldDrafts.set(account, slug, 'meaningExcluded', String(on))
              }}
            />
            <label for="meaning-out">{S.meaningOut}</label>
          </div>
          <p class="hint" id="meaning-out-hint">
            {S.meaningOutHint}
          </p>
          <Said text={said.said} id="meaning-said" focus={said.focus} />
          <div class="actions">
            <Button
              type="submit"
              pending={pending}
              pendingLabel={S.saving}
              blocked={archived ? S.archivedNote : blocked()}
            >
              {S.save}
            </Button>
          </div>
        </form>
      </PartBody>
    </Part>
  )
}

const ENTRY_TYPE_ORDER = [
  'step',
  'attempt',
  'summary',
  'note',
  'learning',
  'decision',
  'fact',
  'preference',
  'correction',
]

// The sign of each type: the section's where it has one (decisions), its own otherwise.
const ENTRY_TYPE_ICONS: Record<string, IconName> = {
  step: 'step',
  attempt: 'attempt',
  summary: 'summary',
  note: 'note',
  learning: 'learning',
  decision: 'decisions',
  fact: 'fact',
  preference: 'preference',
  correction: 'correction',
}

// One type of entry: what it is, how long it lasts drawn as a bar, its days as a sentence and a switch for never. An
// empty box and the switch on are the same thing. What is not saved yet is marked; the default shows only where it is
// not the value, with the way back to it.
function LifetimeRow({
  type,
  value,
  saved,
  standard,
  problem,
  onValue,
}: {
  type: string
  value: string
  saved: number | null
  standard: number | null
  problem: string | null
  onValue: (v: string) => void
}) {
  // The days written in the box and left there, or there when «never» was switched on: what switching it off brings
  // back. Never a number half deleted: typing again forgets it until the box is left.
  const last = useRef<string | undefined>(undefined)
  const keep = () => {
    if (lifetimeOf(value)) last.current = value.trim()
  }
  const days = lifetimeOf(value)
  const id = `lifetime-${type}`
  const name = S.entryTypes[type] ?? type
  const unsaved = days !== saved
  const custom = days !== standard
  const described = [
    problem ? `${id}-problem` : '',
    `${id}-says`,
    unsaved ? `${id}-unsaved` : '',
    custom ? `${id}-default` : '',
  ]
  return (
    <li class="life">
      <span class="life-sign">
        <Icon name={ENTRY_TYPE_ICONS[type] ?? 'note'} size={20} />
      </span>
      <div class="life-what">
        <p class="life-name">
          <span>{S.entryTypeNames[type] ?? type}</span>
          {unsaved ? (
            <span class="tag warn" id={`${id}-unsaved`}>
              {S.unsaved}
            </span>
          ) : null}
        </p>
        <p class="life-says" id={`${id}-says`}>
          {S.entryTypeSays[type]}
        </p>
      </div>
      <div class="life-bar" aria-hidden="true">
        <span style={{ width: `${(lifetimeShare(days) * 100).toFixed(1)}%` }} />
      </div>
      <div class={days === null ? 'life-value forever' : 'life-value'}>
        <input
          type="text"
          id={id}
          inputMode="numeric"
          autocomplete="off"
          maxLength={6}
          placeholder="–"
          aria-label={S.lifetimeType(name)}
          aria-invalid={problem ? 'true' : undefined}
          aria-describedby={described.filter(Boolean).join(' ')}
          value={value}
          onInput={(e) => {
            last.current = undefined
            onValue(e.currentTarget.value)
          }}
          onBlur={keep}
        />
        <span class="life-unit" aria-hidden="true">
          {S.lifetimeUnit(days ?? 0)}
        </span>
      </div>
      <label class="life-never">
        <input
          type="checkbox"
          // biome-ignore lint/a11y/useAriaPropsForRole: a native checkbox says whether it is on; aria-checked on it is an error
          role="switch"
          class="switch"
          aria-label={S.lifetimeNeverOf(name)}
          checked={days === null}
          onChange={(e) => {
            if (e.currentTarget.checked) keep()
            onValue(e.currentTarget.checked ? '' : lifetimeBack(last.current, saved, standard))
          }}
        />
        <span>{S.lifetimeExpires}</span>
      </label>
      {custom ? (
        <p class="life-default">
          <span id={`${id}-default`}>{S.lifetimeDefault(standard)}</span>
          <button
            type="button"
            class="linkish"
            onClick={() => {
              onValue(standard === null ? '' : String(standard))
              document.getElementById(id)?.focus()
            }}
          >
            {S.lifetimeBackTo(standard)}
          </button>
        </p>
      ) : null}
      {problem ? (
        <p class="problem" id={`${id}-problem`}>
          {problem}
        </p>
      ) : null}
    </li>
  )
}

const lifetimeText = (d: number | null | undefined) => (d == null ? '' : String(d))

// How long each type of entry lasts without use (spec learning-memory B2, redesigned by rsc-brain-members-and-days): a
// list from what lasts least to what lasts forever, as it was when the screen opened, so nothing moves while someone
// writes. One Save for all, off until something changes, and Discard.
function Lifetimes({ slug, archived }: { slug: string; archived: boolean }) {
  const { r, base, pending, error, said, theirs, save, follow, settle } = usePart(slug)
  const [v, setV] = useState<Record<string, string> | null>(null)
  // The types written on since the last Save: its answer never replaces them, not even one put back as it was.
  const since = useRef(new Set<string>())
  // Goes up with each Discard: the rows start again, with no number remembered.
  const [round, setRound] = useState(0)
  const [order, setOrder] = useState(ENTRY_TYPE_ORDER)
  const [problems, setProblems] = useState<Record<string, string>>({})
  const read = () =>
    Object.fromEntries(ENTRY_TYPE_ORDER.map((t) => [t, lifetimeText(base?.entryLifetimes?.[t])]))
  useEffect(() => {
    if (!base?.entryLifetimes) return
    if (v === null) {
      setV(read())
      setOrder(lifetimeOrder(ENTRY_TYPE_ORDER, base.entryLifetimes))
    } else
      for (const t of ENTRY_TYPE_ORDER.filter((x) => !since.current.has(x)))
        follow(
          (x) => lifetimeText(x.entryLifetimes?.[t]),
          (f) => setV((prev) => (prev ? { ...prev, [t]: f(prev[t] ?? '') } : prev)),
        )
  }, [base])
  const savedOf = (t: string) => base?.entryLifetimes?.[t] ?? null
  const changed = v !== null && ENTRY_TYPE_ORDER.some((t) => lifetimeOf(v[t] ?? '') !== savedOf(t))
  // Someone else saved meanwhile, and what is written here is what they saved: said, and no conflict is left.
  useEffect(() => {
    if (!theirs || v === null || changed) return
    settle()
    said.say(S.lifetimesTheirs)
  }, [theirs, v, changed])
  if (base && !base.entryLifetimes) return null
  return (
    <Part id="lifetimes" title={S.lifetimes} lead={S.lifetimesLead}>
      <PartBody r={r} rows={9} ready={base !== null && v !== null}>
        {v ? (
          <form
            class="settings-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              const p: Record<string, string> = {}
              const next: Record<string, number | null> = {}
              for (const t of ENTRY_TYPE_ORDER) {
                const d = lifetimeOf(v[t] ?? '')
                if (d === undefined) p[t] = S.lifetimeProblem
                else next[t] = d
              }
              setProblems(p)
              const first = order.find((t) => p[t])
              if (first) {
                document.getElementById(`lifetime-${first}`)?.focus()
                return
              }
              since.current.clear()
              void save({ entryLifetimes: next })
            }}
          >
            {archived ? <p class="note">{S.archivedNote}</p> : null}
            <FormAlert error={error} />
            {changed && theirs?.entryLifetimes ? (
              <Conflict>
                <ul class="theirs-values">
                  {order.map((t) => (
                    <li key={t}>
                      {S.entryTypeNames[t] ?? t}:{' '}
                      <strong>{theirs.entryLifetimes?.[t] ?? S.lifetimeNever}</strong>
                    </li>
                  ))}
                </ul>
              </Conflict>
            ) : null}
            <ul class="life-list">
              {order.map((t) => (
                <LifetimeRow
                  key={`${t} ${round}`}
                  type={t}
                  value={v[t] ?? ''}
                  saved={savedOf(t)}
                  standard={base?.entryLifetimesDefault?.[t] ?? null}
                  problem={problems[t] || null}
                  onValue={(x) => {
                    since.current.add(t)
                    setV((prev) => ({ ...prev, [t]: x }))
                    said.say(null)
                    if (problems[t]) setProblems({ ...problems, [t]: '' })
                  }}
                />
              ))}
            </ul>
            <Said text={said.said} id="lifetimes-said" focus={said.focus} />
            <div class="actions">
              <Button
                type="submit"
                kind="primary"
                pending={pending}
                pendingLabel={S.saving}
                blocked={archived ? S.archivedNote : (blocked() ?? (changed ? null : S.lifetimesSame))}
              >
                {S.save}
              </Button>
              {changed ? (
                <Button
                  kind="quiet"
                  blocked={pending ? T.states.writePending : null}
                  onClick={() => {
                    setV(read())
                    setProblems({})
                    setRound((n) => n + 1)
                    since.current.clear()
                    settle()
                    said.say(S.discarded, true)
                  }}
                >
                  {S.discard}
                </Button>
              ) : null}
            </div>
          </form>
        ) : null}
      </PartBody>
    </Part>
  )
}

function Health({ slug, archived, account }: { slug: string; archived: boolean; account: string }) {
  const { r, base, pending, error, said, theirs, save, follow } = usePart(slug)
  const [v, setV] = useState<Record<ThresholdName, string> | null>(null)
  const [problems, setProblems] = useState<Partial<Record<ThresholdName, string>>>({})
  useEffect(() => {
    const kept = (k: ThresholdName) => fieldDrafts.get(account, slug, k)
    if (base && v === null)
      setV({
        staleDays: kept('staleDays') ?? String(base.staleDays),
        longChars: kept('longChars') ?? String(base.longChars),
      })
    else
      for (const k of ['staleDays', 'longChars'] as const)
        follow(
          (x) => String(x[k]),
          (f) => setV((prev) => (prev ? { ...prev, [k]: f(prev[k]) } : prev)),
        )
  }, [base])
  const fields: Array<{ k: ThresholdName; label: string; hint: string }> = [
    { k: 'staleDays', label: S.staleDays, hint: S.staleHint },
    { k: 'longChars', label: S.longChars, hint: S.longHint },
  ]
  return (
    <Part id="health" title={S.health} lead={S.healthLead}>
      <PartBody r={r} rows={2} ready={base !== null && v !== null}>
        {v ? (
          <form
            class="settings-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              const p = thresholdProblems(v)
              setProblems(p)
              const first = fields.find((f) => p[f.k])
              if (first) {
                document.getElementById(`threshold-${first.k}`)?.focus()
                return
              }
              void save({
                staleDays: Number(v.staleDays),
                longChars: Number(v.longChars),
              }).then((done) => {
                if (done) for (const f of fields) fieldDrafts.clear(account, slug, f.k)
              })
            }}
          >
            {archived ? <p class="note">{S.archivedNote}</p> : null}
            <FormAlert error={error} />
            {theirs ? (
              <Conflict>
                <ul class="theirs-values">
                  {fields.map((f) => (
                    <li key={f.k}>
                      {f.label}: <strong>{theirs[f.k]}</strong>
                    </li>
                  ))}
                </ul>
              </Conflict>
            ) : null}
            <div class="thresholds">
              {fields.map((f) => (
                <Field
                  key={f.k}
                  id={`threshold-${f.k}`}
                  label={f.label}
                  hint={f.hint}
                  inputMode="numeric"
                  value={v[f.k]}
                  problem={problems[f.k] ?? null}
                  min={THRESHOLDS[f.k].min}
                  max={THRESHOLDS[f.k].max}
                  onValue={(x) => {
                    setV({ ...v, [f.k]: x })
                    if (base && x === String(base[f.k])) fieldDrafts.clear(account, slug, f.k)
                    else fieldDrafts.set(account, slug, f.k, x)
                    said.say(null)
                    if (problems[f.k]) setProblems({ ...problems, [f.k]: undefined })
                  }}
                />
              ))}
            </div>
            <Said text={said.said} id="health-said" focus={said.focus} />
            <div class="actions">
              <Button
                type="submit"
                pending={pending}
                pendingLabel={S.saving}
                blocked={archived ? S.archivedNote : blocked()}
              >
                {S.save}
              </Button>
            </div>
          </form>
        ) : null}
      </PartBody>
    </Part>
  )
}

// Sleep (spec rsc-brain-sleep): whether this brain says that one is due, every how long and with how many entries; and who is
// in charge of doing it.
const SLEEP_FIELDS = ['sleepEnabled', 'sleepHours', 'sleepEntries'] as const
type SleepField = (typeof SLEEP_FIELDS)[number]

function SleepPart({ slug, archived, account }: { slug: string; archived: boolean; account: string }) {
  const Z = T.sleep
  const { r, base, pending, error, said, theirs, save, follow } = usePart(slug)
  const [v, setV] = useState<Record<SleepField, string> | null>(null)
  const [problems, setProblems] = useState<Partial<Record<SleepLimit, string>>>({})
  useEffect(() => {
    if (base && v === null) {
      const kept = (k: SleepField) => fieldDrafts.get(account, slug, k) ?? String(base[k])
      setV({
        sleepEnabled: kept('sleepEnabled'),
        sleepHours: kept('sleepHours'),
        sleepEntries: kept('sleepEntries'),
      })
    } else
      for (const k of SLEEP_FIELDS)
        follow(
          (x) => String(x[k]),
          (f) => setV((prev) => (prev ? { ...prev, [k]: f(prev[k]) } : prev)),
        )
  }, [base])
  useArrival('sleep-title', v !== null)
  const fields: Array<{ k: SleepLimit; label: string; hint: string }> = [
    { k: 'sleepHours', label: Z.hours, hint: Z.hoursHint },
    { k: 'sleepEntries', label: Z.entries, hint: Z.entriesHint },
  ]
  const change = (k: SleepField, x: string) => {
    setV((prev) => (prev ? { ...prev, [k]: x } : prev))
    if (base && x === String(base[k])) fieldDrafts.clear(account, slug, k)
    else fieldDrafts.set(account, slug, k, x)
    said.say(null)
  }
  return (
    <Part id="sleep" title={Z.settings} lead={Z.settingsLead}>
      <PartBody r={r} rows={3} ready={base !== null && v !== null}>
        {v ? (
          <form
            class="settings-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              const p = sleepProblems(v)
              setProblems(p)
              const first = fields.find((f) => p[f.k])
              if (first) {
                document.getElementById(`sleep-${first.k}`)?.focus()
                return
              }
              void save({
                sleepEnabled: v.sleepEnabled === 'true',
                sleepHours: Number(v.sleepHours),
                sleepEntries: Number(v.sleepEntries),
              }).then((done) => {
                if (!done) return
                for (const k of SLEEP_FIELDS) fieldDrafts.clear(account, slug, k)
                // Memory use says whether one is due with what was saved.
                invalidate(`brain:${slug}:sleep`)
              })
            }}
          >
            {archived ? <p class="note">{S.archivedNote}</p> : null}
            <FormAlert error={error} />
            {theirs ? (
              <Conflict>
                <ul class="theirs-values">
                  <li>
                    {Z.enabled}: <strong>{theirs.sleepEnabled ? Z.theirsOn : Z.theirsOff}</strong>
                  </li>
                  {fields.map((f) => (
                    <li key={f.k}>
                      {f.label}: <strong>{theirs[f.k]}</strong>
                    </li>
                  ))}
                </ul>
              </Conflict>
            ) : null}
            <div class="pick">
              <input
                type="checkbox"
                id="sleep-enabled"
                checked={v.sleepEnabled === 'true'}
                aria-describedby="sleep-enabled-hint"
                onChange={(e) => change('sleepEnabled', String(e.currentTarget.checked))}
              />
              <label for="sleep-enabled">{Z.enabled}</label>
            </div>
            <p class="hint" id="sleep-enabled-hint">
              {Z.enabledHint}
            </p>
            <div class="thresholds">
              {fields.map((f) => (
                <Field
                  key={f.k}
                  id={`sleep-${f.k}`}
                  label={f.label}
                  hint={f.hint}
                  inputMode="numeric"
                  value={v[f.k]}
                  problem={problems[f.k] ?? null}
                  min={SLEEP_LIMITS[f.k].min}
                  max={SLEEP_LIMITS[f.k].max}
                  onValue={(x) => {
                    change(f.k, x)
                    if (problems[f.k])
                      setProblems(Object.fromEntries(Object.entries(problems).filter(([k]) => k !== f.k)))
                  }}
                />
              ))}
            </div>
            <Said text={said.said} id="sleep-said" focus={said.focus} />
            <div class="actions">
              <Button
                type="submit"
                pending={pending}
                pendingLabel={S.saving}
                blocked={archived ? S.archivedNote : blocked()}
              >
                {S.save}
              </Button>
            </div>
          </form>
        ) : null}
      </PartBody>
      <SleepKeeper slug={slug} />
    </Part>
  )
}

// Whether the agent of a curator may clean what is blocked when they say so (spec rsc-brain-cleanup-with-permission, L10).
function CleanupPart({ slug, archived, account }: { slug: string; archived: boolean; account: string }) {
  const C = T.cleanup
  const { r, base, pending, error, said, theirs, save, follow } = usePart(slug)
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => {
    if (base && on === null) {
      const kept = fieldDrafts.get(account, slug, 'cleanupEnabled')
      setOn(kept === undefined ? base.cleanupEnabled : kept === 'true')
    } else
      follow(
        (x) => x.cleanupEnabled,
        (f) => setOn((prev) => (prev === null ? prev : f(prev))),
      )
  }, [base])
  useArrival('cleanup-title', on !== null)
  return (
    <Part id="cleanup" title={C.settings} lead={C.settingsLead}>
      <PartBody r={r} rows={1} ready={base !== null && on !== null}>
        {on === null ? null : (
          <form
            class="settings-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              void save({ cleanupEnabled: on }).then((done) => {
                if (done) fieldDrafts.clear(account, slug, 'cleanupEnabled')
              })
            }}
          >
            {archived ? <p class="note">{S.archivedNote}</p> : null}
            <FormAlert error={error} />
            {theirs ? (
              <Conflict>
                <ul class="theirs-values">
                  <li>
                    {C.enabled}:{' '}
                    <strong>{theirs.cleanupEnabled ? T.sleep.theirsOn : T.sleep.theirsOff}</strong>
                  </li>
                </ul>
              </Conflict>
            ) : null}
            <div class="pick">
              <input
                type="checkbox"
                id="cleanup-enabled"
                checked={on}
                aria-describedby="cleanup-enabled-hint"
                onChange={(e) => {
                  const x = e.currentTarget.checked
                  setOn(x)
                  if (base && x === base.cleanupEnabled) fieldDrafts.clear(account, slug, 'cleanupEnabled')
                  else fieldDrafts.set(account, slug, 'cleanupEnabled', String(x))
                  said.say(null)
                }}
              />
              <label for="cleanup-enabled">{C.enabled}</label>
            </div>
            <p class="hint" id="cleanup-enabled-hint">
              {C.enabledHint}
            </p>
            <Said text={said.said} id="cleanup-said" focus={said.focus} />
            <div class="actions">
              <Button
                type="submit"
                pending={pending}
                pendingLabel={S.saving}
                blocked={archived ? S.archivedNote : blocked()}
              >
                {S.save}
              </Button>
            </div>
          </form>
        )}
      </PartBody>
    </Part>
  )
}

function Archive({ brain }: { brain: BrainInfo }) {
  const [asking, setAsking] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const said = useSaid()
  const archived = brain.status === 'archived'
  const run = async (to: boolean) => {
    setPending(true)
    setError(null)
    try {
      await api.call(to ? 'archiveBrain' : 'unarchiveBrain', { path: { slug: brain.slug } })
      setAsking(false)
      await brainResource(brain.slug).reload()
      invalidate('brains')
      said.say(to ? S.archived(brain.name) : S.active(brain.name), true)
    } catch (e) {
      setError(e as ApiError)
    } finally {
      setPending(false)
    }
  }
  return (
    <Part id="archive" title={S.archive} lead={archived ? S.archivedLead : S.archiveLead}>
      <Said text={said.said} id="archive-said" focus={said.focus} />
      <FormAlert error={asking ? null : error} />
      <ul class="plain-list">
        <li>{S.archiveStops}</li>
        <li>{S.archiveKeeps}</li>
      </ul>
      <div class="actions">
        {archived ? (
          <Button
            pending={pending}
            pendingLabel={T.states.pending}
            blocked={blocked()}
            onClick={() => void run(false)}
          >
            {S.unarchiveButton}
          </Button>
        ) : (
          <Button blocked={blocked()} onClick={() => setAsking(true)}>
            {S.archiveButton}
          </Button>
        )}
      </div>
      <Dialog open={asking} title={S.archiveTitle(brain.name)} onClose={() => setAsking(false)}>
        <p>{S.archiveStops}</p>
        <p>{S.archiveKeeps}</p>
        <FormAlert error={error} />
        <div class="actions">
          <Button
            kind="danger"
            pending={pending}
            pendingLabel={T.states.pending}
            blocked={blocked()}
            onClick={() => void run(true)}
          >
            {S.archiveConfirm(brain.name)}
          </Button>
          <Button kind="quiet" onClick={() => setAsking(false)}>
            {S.cancel}
          </Button>
        </div>
      </Dialog>
    </Part>
  )
}

// Export (spec B7): the zip is made by the server as it is read; the screen says what has arrived until it is
// whole, then saves it under the server's name and says so. A refusal keeps the choices and says what to do.
function Export({ brain }: { brain: BrainInfo }) {
  const [format, setFormat] = useState<ExportFormat>('readable')
  const [forgotten, setForgotten] = useState(false)
  const [busy, setBusy] = useState(false)
  const [received, setReceived] = useState<number | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const go = async () => {
    setBusy(true)
    setError(null)
    setSaved(null)
    setReceived(null)
    try {
      const got = await api.download('exportBrain', exportAsk(brain.slug, format, forgotten), setReceived)
      const href = URL.createObjectURL(got.blob)
      const a = document.createElement('a')
      a.href = href
      a.download = got.name
      document.body.append(a)
      a.click()
      a.remove()
      // The browser has taken the file once the click is handled; the address is let go a while later.
      setTimeout(() => URL.revokeObjectURL(href), 60_000)
      setSaved(S.exportSaved(got.name, sizeLabel(got.bytes)))
    } catch (e) {
      setError(e as ApiError)
    } finally {
      setBusy(false)
    }
  }
  const choice = (value: ExportFormat, label: string, hint: string) => (
    <div class="pick">
      <input
        type="radio"
        name="export-format"
        id={`export-${value}`}
        checked={format === value}
        aria-describedby={`export-${value}-hint`}
        onChange={() => {
          setFormat(value)
          setSaved(null)
        }}
      />
      <label for={`export-${value}`}>{label}</label>
      <span class="reason" id={`export-${value}-hint`}>
        {hint}
      </span>
    </div>
  )
  return (
    <Part id="export" title={S.exportTitle} lead={S.exportLead}>
      <form
        class="export-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy) void go()
        }}
      >
        <FormAlert error={error} />
        <fieldset class="choices">
          <legend>{S.exportFormat}</legend>
          {choice('readable', S.exportReadable, S.exportReadableHint)}
          {choice('faithful', S.exportFaithful, S.exportFaithfulHint)}
        </fieldset>
        <div class="pick">
          <input
            type="checkbox"
            id="export-forgotten"
            checked={forgotten}
            aria-describedby="export-forgotten-hint"
            onChange={(e) => {
              setForgotten(e.currentTarget.checked)
              setSaved(null)
            }}
          />
          <label for="export-forgotten">{S.exportForgotten}</label>
          <span class="reason" id="export-forgotten-hint">
            {S.exportForgottenHint}
          </span>
        </div>
        <div class="actions">
          <Button
            type="submit"
            kind="primary"
            pending={busy}
            pendingLabel={S.exportPreparing}
            blocked={blocked()}
          >
            {S.exportButton}
          </Button>
        </div>
        <p class={busy ? 'said' : 'said ok'} role="status">
          {busy ? S.exportWorking(received === null ? null : sizeLabel(received)) : saved}
        </p>
      </form>
    </Part>
  )
}

// Import (spec B7 «Importar»): a .zip of a documentation folder or a faithful export goes up into this brain while
// it is empty. The file is checked before it goes (a .zip, not empty, at most 50 MB); while it goes the screen says
// how much has; then that the server is writing; then what came in and what did not, and where to look. A refusal
// keeps the file chosen and says what to do. A brain with content says so instead of offering the form.
function Import({ brain }: { brain: BrainInfo }) {
  const I = S.import
  const ov = overviewResource(brain.slug)
  const o = ov.data.value
  const [file, setFile] = useState<File | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState<[number, number] | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [done, setDone] = useState<{ report: ImportReport; file: string } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const saidRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (done) saidRef.current?.focus()
  }, [done])
  // As the server decides it (any page, entry or proposal, or an earlier import); until the overview is read,
  // there is no form to send (review of PR32).
  const full = o ? !o.firstSteps.importable : false
  const go = async () => {
    if (!file) {
      setProblem(problem ?? I.choose)
      input.current?.focus()
      return
    }
    setBusy(true)
    setError(null)
    setSent([0, file.size])
    try {
      const got = await api.upload<{ report: ImportReport }>(
        'importBrain',
        importAsk(brain.slug, file.name),
        file,
        (s, t) => setSent([s, t]),
      )
      setDone({ report: got.report, file: file.name })
      invalidate(`brain:${brain.slug}`)
      invalidate('brains')
    } catch (e) {
      setError(e as ApiError)
    } finally {
      setBusy(false)
      setSent(null)
    }
  }
  const status =
    busy && sent ? (sent[0] < sent[1] ? I.sending(sizeLabel(sent[0]), sizeLabel(sent[1])) : I.working) : null
  const href = (p: string) => `/b/${encodeURIComponent(brain.slug)}${p}`
  return (
    <Part id="import" title={I.title} lead={I.lead}>
      {done ? (
        <section class="import-report" aria-labelledby="import-report-title">
          <h3 id="import-report-title" tabIndex={-1} ref={saidRef}>
            {I.reportTitle}
          </h3>
          <p class="said ok" role="status">
            {importDone(done.report, done.file)}
          </p>
          {done.report.people ? (
            <p>{I.people(done.report.people.matched, done.report.people.authors)}</p>
          ) : null}
          <div class="actions">
            <a class="button primary" href={href('/wiki')}>
              {I.openWiki}
            </a>
            <a class="button secondary" href={href('/wiki/graph')}>
              {I.openGraph}
            </a>
          </div>
          {done.report.totals.ignored ? (
            <details>
              <summary class="import-count">{I.ignored(done.report.totals.ignored)}</summary>
              <ul class="plain-list">
                {done.report.ignored.map((i) => (
                  <li key={i.path}>
                    <code>{i.path}</code> — {whyText(i.why)}
                  </li>
                ))}
              </ul>
              {done.report.totals.ignored > done.report.ignored.length ? (
                <p class="muted">{I.more(done.report.totals.ignored - done.report.ignored.length)}</p>
              ) : null}
            </details>
          ) : null}
          {done.report.totals.unresolved ? (
            <details>
              <summary class="import-count">{I.unresolved(done.report.totals.unresolved)}</summary>
              <ul class="plain-list">
                {done.report.unresolved.map((u) => (
                  <li key={`${u.from} ${u.target}`}>
                    <code>{u.target}</code> {I.from(u.from)}
                    {u.why === 'left_out' ? ` ${I.leftOut}` : null}
                  </li>
                ))}
              </ul>
              {done.report.totals.unresolved > done.report.unresolved.length ? (
                <p class="muted">{I.more(done.report.totals.unresolved - done.report.unresolved.length)}</p>
              ) : null}
            </details>
          ) : null}
          {done.report.totals.recoded ? (
            <details>
              <summary class="import-count">{I.recoded(done.report.totals.recoded)}</summary>
              <p class="muted">{I.recodedLead}</p>
              <ul class="plain-list">
                {done.report.recoded.map((f) => (
                  <li key={f}>
                    <code>{f}</code>
                  </li>
                ))}
              </ul>
              {done.report.totals.recoded > done.report.recoded.length ? (
                <p class="muted">{I.more(done.report.totals.recoded - done.report.recoded.length)}</p>
              ) : null}
            </details>
          ) : null}
          {done.report.totals.renamed ? (
            <details>
              <summary class="import-count">{I.renamed(done.report.totals.renamed)}</summary>
              <ul class="plain-list">
                {done.report.renamed.map((r) => (
                  <li key={r.path}>
                    <code>{r.path}</code> {I.becomes} <code>{r.address}</code>
                  </li>
                ))}
              </ul>
              {done.report.totals.renamed > done.report.renamed.length ? (
                <p class="muted">{I.more(done.report.totals.renamed - done.report.renamed.length)}</p>
              ) : null}
            </details>
          ) : null}
        </section>
      ) : brain.status === 'archived' ? (
        <p class="alert warn">{I.archived}</p>
      ) : !o ? (
        ov.error.value ? (
          <ErrorState error={ov.error.value} onRetry={() => void ov.reload()} />
        ) : (
          <Skeleton rows={2} />
        )
      ) : full ? (
        <p class="alert warn">{I.already}</p>
      ) : (
        <form
          class="import-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            if (!busy) void go()
          }}
        >
          <ul class="plain-list">
            {I.what.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
          <p>{I.emptyOnly}</p>
          <p class="muted">{I.peopleLead}</p>
          <FormAlert error={error} />
          <div class="field">
            <label for="import-file">{I.file}</label>
            <span class="hint" id="import-file-hint">
              {I.fileHint}
            </span>
            <input
              ref={input}
              id="import-file"
              type="file"
              accept=".zip,application/zip"
              disabled={busy}
              aria-describedby={`import-file-hint${problem ? ' import-file-problem' : ''}`}
              aria-invalid={problem ? 'true' : undefined}
              onChange={(e) => {
                const f = e.currentTarget.files?.[0] ?? null
                setError(null)
                const p = f ? fileProblem(f) : null
                setProblem(p)
                setFile(f && !p ? f : null)
              }}
            />
            {problem ? (
              <span class="problem" id="import-file-problem">
                {problem}
              </span>
            ) : null}
          </div>
          <div class="actions">
            <Button type="submit" kind="primary" pending={busy} pendingLabel={I.pending} blocked={blocked()}>
              {I.button}
            </Button>
          </div>
          <p class="said" role="status">
            {status}
          </p>
        </form>
      )}
    </Part>
  )
}

function Delete({ brain }: { brain: BrainInfo }) {
  const [asking, setAsking] = useState(false)
  const [typed, setTyped] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const { route } = useLocation()
  const go = async () => {
    if (typed.trim() !== brain.slug) {
      setProblem(S.deleteNeed(brain.slug))
      document.getElementById('delete-confirm')?.focus()
      return
    }
    setPending(true)
    setError(null)
    try {
      await api.call('deleteBrain', { path: { slug: brain.slug }, body: { confirm: brain.slug } })
      setAsking(false)
      invalidate('brains')
      justDeleted.value = brain.name
      route('/', true)
    } catch (e) {
      setError(e as ApiError)
    } finally {
      setPending(false)
    }
  }
  return (
    <Part id="delete" title={S.deleteSection} lead={S.deleteLead}>
      <div class="actions">
        <Button blocked={blocked()} onClick={() => setAsking(true)}>
          {S.deleteButton}
        </Button>
      </div>
      <Dialog
        open={asking}
        title={S.deleteTitle(brain.name)}
        onClose={() => {
          setAsking(false)
          setTyped('')
          setProblem(null)
        }}
      >
        <p>{S.deleteWarn}</p>
        <FormAlert error={error} />
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void go()
          }}
        >
          <Field
            id="delete-confirm"
            label={S.typeToConfirm(brain.slug)}
            value={typed}
            problem={problem}
            autocomplete="off"
            autocapitalize="off"
            spellcheck={false}
            onValue={(v) => {
              setTyped(v)
              setProblem(null)
            }}
          />
          <div class="actions">
            <Button
              type="submit"
              kind="danger"
              pending={pending}
              pendingLabel={T.states.pending}
              blocked={blocked()}
            >
              {S.deleteConfirm(brain.name)}
            </Button>
            <Button kind="quiet" onClick={() => setAsking(false)}>
              {S.cancel}
            </Button>
          </div>
        </form>
      </Dialog>
    </Part>
  )
}

// Arriving on a tab (by a link or by changing tab), the keyboard goes to its first heading, never to the
// page; unless the person is already typing somewhere.
function TabFocus({ tab }: { tab: SettingsTab }) {
  useEffect(() => {
    focusOnArrival(document.querySelector<HTMLElement>('.settings-tab h2'))
  }, [tab])
  return null
}

const TABS: Array<{ tab: SettingsTab; path: string; label: string }> = [
  { tab: 'agents', path: '/agents', label: S.tabs.agents },
  { tab: 'memory', path: '/memory', label: S.tabs.memory },
  { tab: 'health', path: '/health', label: S.tabs.health },
  { tab: 'import', path: '/import', label: S.tabs.import },
  { tab: 'archive', path: '/archive', label: S.tabs.archive },
]

export function BrainSettings({ slug, tab }: { slug: string; tab: SettingsTab }) {
  const who = me().data.value
  const b = brainResource(slug)
  const brain = b.data.value?.brain
  if (!brain || !who) {
    return (
      <>
        <div class="title-row">
          <h1 class="title">{S.title}</h1>
        </div>
        {b.error.value ? (
          <ErrorState error={b.error.value} onRetry={() => void b.reload()} />
        ) : (
          <Skeleton rows={4} />
        )}
      </>
    )
  }
  if (brain.role !== 'curator') {
    return (
      <>
        <div class="title-row">
          <h1 class="title">{S.title}</h1>
        </div>
        <div class="state forbidden" role="alert" data-state="forbidden">
          <span class="kind">{T.kind.noAccess}</span>
          <h2>{T.states.forbiddenTitle}</h2>
          <p>{S.cannot(brain.name)}</p>
          <p class="how">{S.cannotHow(brain.name, curatorNames(brain.slug))}</p>
        </div>
      </>
    )
  }
  const archived = brain.status === 'archived'
  const info: BrainInfo = { slug: brain.slug, name: brain.name, role: brain.role, status: brain.status }
  const base = `/b/${encodeURIComponent(brain.slug)}/settings`
  return (
    <div class="settings">
      <div class="title-row">
        <div class="title-group">
          <h1 class="title">{S.title}</h1>
          <span class="meta">{brain.name}</span>
        </div>
      </div>
      <p class="lead">{S.lead(brain.name)}</p>
      {archived ? <p class="alert warn">{S.archivedBanner}</p> : null}
      <nav class="tabs" aria-label={S.tabsLabel}>
        <ul class="tab-list">
          {TABS.map((t) => (
            <li key={t.tab}>
              <a href={`${base}${t.path}`} aria-current={t.tab === tab ? 'page' : undefined}>
                {t.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <TabFocus tab={tab} />
      <div class="settings-tab">
        {tab === 'agents' ? (
          <>
            <Repositories brain={info} archived={archived} />
            <TextPart slug={brain.slug} archived={archived} account={who.account.id} part="usage" />
            <TextPart slug={brain.slug} archived={archived} account={who.account.id} part="guide" />
            <Meaning slug={brain.slug} archived={archived} account={who.account.id} />
          </>
        ) : null}
        {tab === 'memory' ? <Lifetimes slug={brain.slug} archived={archived} /> : null}
        {tab === 'health' ? (
          <>
            <Health slug={brain.slug} archived={archived} account={who.account.id} />
            <SleepPart slug={brain.slug} archived={archived} account={who.account.id} />
            <CleanupPart slug={brain.slug} archived={archived} account={who.account.id} />
          </>
        ) : null}
        {tab === 'import' ? (
          <>
            <Import brain={info} />
            <Export brain={info} />
          </>
        ) : null}
        {tab === 'archive' ? (
          <>
            <Archive brain={info} />
            {who.account.isAdmin ? <Delete brain={info} /> : null}
          </>
        ) : null}
      </div>
    </div>
  )
}
