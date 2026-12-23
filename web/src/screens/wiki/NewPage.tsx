// «New page» (e2e findings F25, F42): a person makes a wiki page from the web, without an agent. Who: a curator or a
// contributor of the brain; a reader is told who can. The same rules as every other change: a curator writes it
// directly, as an edit by hand; a contributor's text goes to the journal as a note of theirs and the page is proposed
// citing it, so it applies at once (a person in the web saw what they wrote) or, in a brain that asks first, waits in
// Proposals for a curator. Done when: the new page is open with «Created», or the proposal says it waits.
import { useState } from 'preact/hooks'
import { useLocation } from 'preact-iso'
import { ApiError } from '../../api/client.ts'
import { api } from '../../api/index.ts'
import { slugOf } from '../../lib/brains.ts'
import { short } from '../../lib/clip.ts'
import { PAGE_TYPES } from '../../lib/wiki.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { Field } from '../../ui/Field.tsx'
import { Empty, FormAlert } from '../../ui/states.tsx'
import type { BrainOne } from '../Brain.tsx'
import { blockedNow, mapHref, pageHref, useBrain, WikiHead } from './common.tsx'
import { wikiChanged } from './data.ts'
import { wikiNotice } from './Edit.tsx'

const ADDRESS = /^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)*$/
export const newPageHref = (slug: string) => `${mapHref(slug)}/new`

// Who may make a page from the web, and how: directly (a curator), as a proposal (a contributor), or not at all.
export function newPageWay(brain: Pick<BrainOne, 'role' | 'status'>): 'direct' | 'propose' | null {
  if (brain.status === 'archived') return null
  if (brain.role === 'curator') return 'direct'
  if (brain.role === 'contributor') return 'propose'
  return null
}

// The problems of a check, as a refusal the form shows like any other (nothing was written).
const checkRefusal = (problems: { op: number | null; message: string }[]) =>
  new ApiError(400, 'proposal_invalid', T.wiki.newRefused, '', undefined, { problems })

type Problems = { title?: string | undefined; address?: string | undefined }
type Proposed = { status: string; proposal: { id: string; status: string } }

function Form({ slug, way }: { slug: string; way: 'direct' | 'propose' }) {
  const w = T.wiki
  const { route } = useLocation()
  const [title, setTitle] = useState('')
  const [address, setAddress] = useState('')
  const [edited, setEdited] = useState(false)
  const [type, setType] = useState('guide')
  const [summary, setSummary] = useState('')
  const [body, setBody] = useState('')
  const [problems, setProblems] = useState<Problems>({})
  const [error, setError] = useState<ApiError | null>(null)
  const [pending, setPending] = useState(false)
  const submit = async (e: Event) => {
    e.preventDefault()
    if (pending) return
    setError(null)
    const p: Problems = {}
    if (!title.trim()) p.title = w.newNeedTitle
    if (!ADDRESS.test(address) || address.length > 200) p.address = w.newNeedAddress
    setProblems(p)
    const first = p.title ? 'new-title' : p.address ? 'new-address' : null
    if (first) return document.getElementById(first)?.focus()
    setPending(true)
    const op = {
      op: 'create',
      address,
      type,
      title: title.trim(),
      summary: summary.trim(),
      body,
      tags: [],
      links: [],
      reason: w.newPageReason,
    }
    try {
      if (way === 'direct') {
        await api.call('wikiChange', { path: { slug }, body: { ...op, sources: [] } })
      } else {
        // Checked before anything is written (round 2): a refused page must not leave a note behind in the journal.
        // The only problem expected here is the missing source, which the note below provides.
        const checked = await api.call<{ problems: { op: number | null; message: string }[] }>('wikiCheck', {
          path: { slug },
          body: { title: w.newPageProposal(short(title.trim(), 180)), ops: [{ ...op, sources: [] }] },
        })
        const blocking = checked.problems.filter((x) => !/cites no sources/.test(x.message))
        if (blocking.length > 0) {
          if (blocking.some((x) => /address/i.test(x.message) && /taken|exists|reserved/i.test(x.message))) {
            setProblems({ address: w.newAddressTaken })
            document.getElementById('new-address')?.focus()
          } else setError(checkRefusal(blocking))
          return
        }
        // What the person wrote is theirs in the journal first; the page cites it, as every proposed page does.
        const note = await api.call<{ receipt: { entryId: string } }>('createEntry', {
          path: { slug },
          body: { type: 'note', title: title.trim(), content: body.trim() || summary.trim() || title.trim() },
        })
        const sent = await api.call<Proposed>('propose', {
          path: { slug },
          body: {
            title: w.newPageProposal(short(title.trim(), 180)),
            reason: w.newPageReason,
            ops: [{ ...op, sources: [{ entryId: note.receipt.entryId }] }],
          },
        })
        if (sent.proposal.status === 'pending') {
          wikiChanged(slug)
          route(`/b/${encodeURIComponent(slug)}/proposals/${encodeURIComponent(sent.proposal.id)}`)
          return
        }
      }
      wikiChanged(slug)
      const at = pageHref(slug, address)
      wikiNotice.value = { path: at, text: w.newCreated }
      route(at)
    } catch (err) {
      const a = err as ApiError
      const where = a.problems?.[0]?.message ?? ''
      if (/address/i.test(where) && /taken|exists|reserved/i.test(where)) {
        setProblems({ address: w.newAddressTaken })
        document.getElementById('new-address')?.focus()
      } else setError(a)
    } finally {
      setPending(false)
    }
  }

  return (
    <form class="form new-page" onSubmit={submit} noValidate>
      <FormAlert error={error} />
      {error?.problems?.length ? (
        <ul class="problems">
          {error.problems.map((p) => (
            <li key={p.message}>{p.message}</li>
          ))}
        </ul>
      ) : null}
      <Field
        id="new-title"
        data-start
        label={w.newTitle}
        name="title"
        autocomplete="off"
        maxLength={700}
        value={title}
        problem={problems.title}
        onValue={(v) => {
          setTitle(v)
          if (!edited) setAddress(slugOf(v))
          if (problems.title) setProblems({ ...problems, title: undefined })
        }}
      />
      <Field
        id="new-address"
        label={w.newAddress}
        hint={w.newAddressHint}
        name="address"
        class="mono"
        autocomplete="off"
        autocapitalize="off"
        spellcheck={false}
        maxLength={200}
        value={address}
        problem={problems.address}
        onValue={(v) => {
          setAddress(v.toLowerCase())
          setEdited(true)
          if (problems.address) setProblems({ ...problems, address: undefined })
        }}
      />
      <div class="field">
        <label for="new-type">{w.type}</label>
        <select
          id="new-type"
          value={type}
          onChange={(e) => setType((e.currentTarget as HTMLSelectElement).value)}
        >
          {PAGE_TYPES.map((t) => (
            <option key={t} value={t}>
              {w.types[t] ?? t}
            </option>
          ))}
        </select>
      </div>
      <Field
        id="new-summary"
        label={w.newSummary}
        hint={w.newSummaryHint}
        name="summary"
        maxLength={500}
        value={summary}
        onValue={setSummary}
      />
      <div class="field">
        <label for="new-body">{w.newBody}</label>
        <span id="new-body-hint" class="hint">
          {w.newBodyHint}
        </span>
        <textarea
          id="new-body"
          name="body"
          rows={12}
          value={body}
          aria-describedby="new-body-hint"
          onInput={(e) => setBody((e.currentTarget as HTMLTextAreaElement).value)}
        />
      </div>
      <p class="meta">{way === 'direct' ? w.newDirectNote : w.newProposeNote}</p>
      <div class="actions">
        <Button
          type="submit"
          kind="primary"
          pending={pending}
          pendingLabel={w.newCreating}
          blocked={blockedNow(false)}
        >
          {w.newCreate}
        </Button>
        <a class="button quiet" href={mapHref(slug)}>
          {w.newCancel}
        </a>
      </div>
    </form>
  )
}

export function WikiNewPage({ slug }: { slug: string }) {
  const { brain, gate } = useBrain(slug)
  if (!brain) return gate
  const w = T.wiki
  const way = newPageWay(brain)
  return (
    <>
      <WikiHead title={w.newPage} lead={w.newPageLead} />
      {way ? (
        <Form slug={slug} way={way} />
      ) : (
        <Empty title={w.newPage}>
          <p>{brain.status === 'archived' ? w.newArchived : w.newReader}</p>
        </Empty>
      )}
    </>
  )
}
