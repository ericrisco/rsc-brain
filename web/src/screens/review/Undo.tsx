// Undoing a change of the wiki (spec learning-memory A2), asked first in a dialog: all or some parts (a part another part
// needs comes along), an optional comment that teaches the agent, and — when a page changed since — the choice to undo
// over it, page by page. An address another page took is never taken back.
import { useState } from 'preact/hooks'
import type { ApiError } from '../../api/client.ts'
import { api } from '../../api/index.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { Dialog } from '../../ui/Dialog.tsx'
import { FormAlert } from '../../ui/states.tsx'
import { blockedNow } from '../wiki/common.tsx'
import { type Change, type Conflict, type Part, type UndoAnswer, undone, withNeeders } from './data.ts'
import { partTitle } from './PartCard.tsx'

const w = T.review

export function UndoDialog({
  open,
  onClose,
  slug,
  change,
  parts,
  onDone,
}: {
  open: boolean
  onClose: () => void
  slug: string
  change: Change
  parts: Part[]
  onDone: (a: UndoAnswer) => void
}) {
  const applied = parts.filter((p) => p.state === 'applied')
  const [some, setSome] = useState(false)
  const [chosen, setChosen] = useState<number[]>([])
  const [comment, setComment] = useState('')
  const [overwrite, setOverwrite] = useState<string[]>([])
  const [conflict, setConflict] = useState<Conflict | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [pending, setPending] = useState(false)
  const going = some ? withNeeders(parts, chosen) : applied.map((p) => p.part)
  const send = async () => {
    if (pending || going.length === 0) return
    setPending(true)
    setError(null)
    try {
      const a = await api.call<UndoAnswer>('undoChange', {
        path: { id: change.id },
        body: {
          ...(some ? { parts: going } : {}),
          ...(comment.trim() ? { comment: comment.trim() } : {}),
          ...(overwrite.length ? { overwrite } : {}),
        },
      })
      undone(slug)
      onDone(a)
    } catch (e) {
      const x = e as ApiError
      if (x.code === 'undo_conflict') {
        const f = x.fields as Partial<Conflict>
        setConflict({ pages: f.pages ?? [], ...(f.addresses ? { addresses: f.addresses } : {}) })
      }
      setError(x)
    } finally {
      setPending(false)
    }
  }
  return (
    <Dialog open={open} title={w.undoTitle} onClose={onClose} locked={pending}>
      <form
        class="undo-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        <p>{w.undoLead}</p>
        <fieldset class="choice">
          <legend class="sr-only">{w.undoTitle}</legend>
          <div class="pick">
            <input
              type="radio"
              id="undo-all"
              name="undo-scope"
              checked={!some}
              onChange={() => setSome(false)}
            />
            <label for="undo-all">{w.undoAll}</label>
          </div>
          {applied.length > 1 ? (
            <div class="pick">
              <input
                type="radio"
                id="undo-some"
                name="undo-scope"
                checked={some}
                onChange={() => setSome(true)}
              />
              <label for="undo-some">{w.undoSome}</label>
            </div>
          ) : null}
        </fieldset>
        {some ? (
          <ul class="plain undo-parts" aria-label={w.undoSome}>
            {applied.map((p) => {
              const forced = going.includes(p.part) && !chosen.includes(p.part)
              const hint = forced ? `undo-part-${p.part}-hint` : undefined
              return (
                <li key={p.part}>
                  <div class="pick">
                    <input
                      type="checkbox"
                      id={`undo-part-${p.part}`}
                      checked={going.includes(p.part)}
                      disabled={forced}
                      aria-describedby={hint}
                      onChange={(e) => {
                        const on = e.currentTarget.checked
                        setChosen((c) => (on ? [...c, p.part] : c.filter((x) => x !== p.part)))
                      }}
                    />
                    <label for={`undo-part-${p.part}`}>
                      {partTitle(p)}{' '}
                      {partTitle(p) === p.address ? null : <span class="meta">{p.address}</span>}
                    </label>
                  </div>
                  {forced ? (
                    <p class="hint" id={hint}>
                      {w.undoNeeds(
                        parts
                          .filter((x) => p.dependsOn.includes(x.part) && going.includes(x.part))
                          .map(partTitle),
                      )}
                    </p>
                  ) : null}
                </li>
              )
            })}
          </ul>
        ) : null}
        {conflict && (conflict.pages.length || conflict.addresses?.length) ? (
          <div class="alert warn" role="alert" data-state="undo-conflict">
            <p>
              <strong>{w.conflictTitle}</strong>
            </p>
            {conflict.pages.length ? (
              <>
                <p>{applied.length > 1 ? w.conflictLead : w.conflictLeadOne}</p>
                <ul class="plain">
                  {conflict.pages.map((c) => (
                    <li key={c.address}>
                      <div class="pick">
                        <input
                          type="checkbox"
                          id={`overwrite-${c.address}`}
                          checked={overwrite.includes(c.address)}
                          onChange={(e) => {
                            const on = e.currentTarget.checked
                            setOverwrite((o) => (on ? [...o, c.address] : o.filter((x) => x !== c.address)))
                          }}
                        />
                        <label for={`overwrite-${c.address}`}>{w.overwrite(c.address)}</label>
                      </div>
                      {c.differs && !c.differs.includes('revision') ? (
                        <p class="hint">
                          {[
                            ...(c.links ?? []).map((l) => w.linkChanged(l.from, l.kind, l.now)),
                            ...c.differs
                              .filter((d) => d.startsWith('linked_page:'))
                              .map((d) => w.linkedPageChanged(d.slice(12))),
                            ...c.differs
                              .filter((d) => ['status', 'addresses', 'links_out'].includes(d))
                              .map((d) => w.otherChanged(d.replace('_', ' '))),
                          ].join(' ')}{' '}
                          {w.overwriteKeeps}
                        </p>
                      ) : c.editedAt ? (
                        <p class="hint">
                          {w.editedAfter(c.editedBy ?? '', c.address, T.dateTime(c.editedAt))}{' '}
                          {w.overwriteNote}
                        </p>
                      ) : (
                        <p class="hint mono">
                          {w.conflictPage(c.address, c.changeRevision, c.currentRevision)}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {conflict.addresses?.length ? (
              <>
                <ul class="plain">
                  {conflict.addresses.map((a) => (
                    <li key={a.address}>{w.addressTaken(a.address, a.heldBy)}</li>
                  ))}
                </ul>
                <p>{w.addressHow}</p>
              </>
            ) : null}
          </div>
        ) : (
          <FormAlert error={error} />
        )}
        <label class="field-label" for="undo-comment">
          {w.comment}
        </label>
        <textarea
          id="undo-comment"
          class="input"
          rows={3}
          maxLength={2000}
          aria-describedby="undo-comment-hint"
          value={comment}
          onInput={(e) => setComment(e.currentTarget.value)}
        />
        <p class="hint" id="undo-comment-hint">
          {w.commentHint}
        </p>
        <div class="actions">
          <Button
            type="submit"
            kind="danger"
            pending={pending}
            pendingLabel={w.undoing}
            blocked={blockedNow(false)}
          >
            {w.confirmUndo}
          </Button>
          <Button kind="quiet" onClick={onClose}>
            {w.cancel}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
