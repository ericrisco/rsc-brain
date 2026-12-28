// Undoing a whole Sleep, asked first in a dialog (spec rsc-brain-sleep, S9): with a comment that teaches the agent if the
// person wants. One under way is stopped with it, and also when it has nothing to undo yet. When something changed after it, nothing is undone yet: the person ticks the pages to undo anyway, and undoes
// the others with the same button, which says whether those ticked go too. What cannot go back at all is said, with why.
import { useRef, useState } from 'preact/hooks'
import type { ApiError } from '../../api/client.ts'
import { api } from '../../api/index.ts'
import {
  inTheWay,
  type NotUndone,
  type SleepStatus,
  type SleepStopped,
  type SleepTold,
  type SleepUndone,
} from '../../lib/sleep.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { Dialog } from '../../ui/Dialog.tsx'
import { FormAlert } from '../../ui/states.tsx'
import { blockedNow } from '../wiki/common.tsx'
import { sleepUndone } from './data.ts'

const w = T.review
const z = T.sleep

// `undoable`: whether something of one that was stopped can be undone now. `left`: the person chose to leave it as it is.
// `undone`: somebody undid it since this opened.
type Ended = SleepStopped & { undoable: boolean; left?: boolean; undone: boolean }
const said = (a: SleepUndone | Ended): string =>
  'sleep' in a && typeof a.sleep === 'object'
    ? a.undone
      ? z.undoneMeanwhile
      : a.sleep.state === 'closed'
        ? z.wasOver
        : a.left
          ? z.stoppedLeft
          : a.sleep.pages.changed && a.undoable
            ? z.stoppedChanged(a.sleep.pages.changed)
            : z.stopped
    : whatWent(a as SleepUndone)

const whatWent = (a: SleepUndone): string =>
  'alreadyUndone' in a
    ? w.alreadyUndone
    : [
        z.done(a.undone.length),
        a.separated.length ? z.doneApart(a.separated.length) : null,
        a.notUndone.length ? z.doneStays(a.notUndone.length) : null,
      ]
        .filter(Boolean)
        .join(' ')

function Dialogue({
  slug,
  sleep,
  onDone,
  onClose,
  onPending,
}: {
  slug: string
  sleep: SleepTold
  onDone: (a: SleepUndone | Ended) => void
  onClose: () => void
  onPending: (on: boolean) => void
}) {
  const [comment, setComment] = useState('')
  const [stays, setStays] = useState<NotUndone[]>([])
  const [over, setOver] = useState<string[]>([])
  const [error, setError] = useState<ApiError | null>(null)
  const [pending, setPending] = useState<'send' | 'leave' | null>(null)
  const warned = useRef<HTMLDivElement>(null)
  const { ask, stay } = inTheWay(stays)
  const conflict = stays.length > 0
  const running = sleep.state === 'open'
  const onlyStop = running && !sleep.undoable
  // A page ticked goes, and those that only stayed because of it.
  const going = (x: NotUndone) =>
    over.includes(x.address) || (x.why === 'linked' && over.includes(x.other ?? ''))
  const left = stays.filter((x) => !going(x)).length
  const others = sleep.changedPages.filter((p) => !p.undone).length - stays.length
  // Whether anything goes besides the pages ticked: other pages, or entries that it joined.
  const more = others > 0 || sleep.joined > sleep.separated
  const nothing = conflict && !more && over.length === 0
  // Leaving it as it is keeps no comment: it is a correction of what is undone, and nothing is.
  const loses = conflict && running && comment.trim() !== ''
  // Its agent may have changed something since this opened, or a person undone it: whether anything of it can be undone is
  // asked once it is over. With no answer, nothing is said of it.
  const end = async (left = false): Promise<Ended> => {
    const a = await api.call<SleepStopped>('endSleep', { path: { id: sleep.id }, body: {} })
    const undone = Boolean(a.sleep.undoneAt) && a.sleep.undoneAt !== sleep.undoneAt
    if (left || undone || !a.sleep.pages.changed) return { ...a, undoable: false, left, undone }
    const now = await api.call<SleepStatus>('sleep', { path: { slug } }).catch(() => null)
    return { ...a, undone, undoable: now?.last?.id === sleep.id && now.last.undoable }
  }
  const send = async (what: 'send' | 'leave' = 'send') => {
    if (pending || (what === 'send' && nothing)) return
    setPending(what)
    onPending(true)
    setError(null)
    try {
      if (what === 'leave') return onDone(await end(true))
      if (onlyStop) return onDone(await end())
      const a = await api.call<SleepUndone>('undoSleep', {
        path: { id: sleep.id },
        body: {
          ...(comment.trim() ? { comment: comment.trim() } : {}),
          ...(over.length ? { overwrite: over } : {}),
          // Once it was said what stands in the way, the rest goes.
          ...(conflict ? { partial: true } : {}),
        },
      })
      // Its agent undid the last of it meanwhile: then the undo had nothing to do, and ended nothing.
      onDone(running && 'alreadyUndone' in a ? await end() : a)
    } catch (e) {
      const x = e as ApiError
      const found = (x.fields as { notUndone?: NotUndone[] } | undefined)?.notUndone ?? []
      if (found.length > 0) {
        setStays(found)
        setTimeout(() => warned.current?.focus())
      } else setError(x)
    } finally {
      setPending(null)
      onPending(false)
    }
  }
  const leaving =
    conflict && running ? (
      <Button
        key="leave"
        pending={pending === 'leave'}
        pendingLabel={T.states.pending}
        blocked={blockedNow(false)}
        aria-describedby={loses ? 'sleep-undo-loses' : undefined}
        onClick={() => void send('leave')}
      >
        {z.stopLeave}
      </Button>
    ) : null
  return (
    <form
      class="undo-form sleep-undo"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        void send()
      }}
    >
      {conflict ? (
        <div
          class="alert warn sleep-conflict"
          role="alert"
          tabIndex={-1}
          ref={warned}
          data-state="undo-conflict"
        >
          <p>
            <strong>{z.conflictTitle}</strong>
          </p>
          {ask.length ? (
            <>
              <p>{z.conflictLead}</p>
              <ul class="plain">
                {ask.map((x) => (
                  <li key={x.address}>
                    <div class="pick">
                      <input
                        type="checkbox"
                        id={`sleep-over-${x.address}`}
                        checked={over.includes(x.address)}
                        aria-describedby={`sleep-over-${x.address}-why`}
                        onChange={(e) => {
                          const on = e.currentTarget.checked
                          setOver((o) => (on ? [...o, x.address] : o.filter((a) => a !== x.address)))
                        }}
                      />
                      <label for={`sleep-over-${x.address}`}>{z.overwrite(x.address)}</label>
                    </div>
                    <p class="hint" id={`sleep-over-${x.address}-why`}>
                      {x.other
                        ? z.changedLinks(x.other)
                        : x.editedAt
                          ? z.changedBy(x.editedBy ?? '', T.dateTime(x.editedAt))
                          : z.changedAfter}
                    </p>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {stay.some((x) => !going(x)) ? (
            <>
              <p>{z.stay}</p>
              <ul class="plain">
                {stay
                  .filter((x) => !going(x))
                  .map((x) => (
                    <li key={x.address}>
                      {(z.stayWhy[x.why] ?? z.stayWhy.person)?.(x.address, x.other ?? '')}
                    </li>
                  ))}
              </ul>
            </>
          ) : null}
          {running ? <p>{z.conflictRunning}</p> : null}
        </div>
      ) : (
        <p>{onlyStop ? z.stopOnlyLead : running ? z.stopLead : z.undoLead}</p>
      )}
      <FormAlert error={error} />
      {onlyStop ? null : (
        <>
          <label class="field-label" for="sleep-undo-comment">
            {w.comment}
          </label>
          <textarea
            id="sleep-undo-comment"
            class="input"
            rows={3}
            maxLength={2000}
            aria-describedby="sleep-undo-comment-hint"
            value={comment}
            onInput={(e) => setComment(e.currentTarget.value)}
          />
          <p class="hint" id="sleep-undo-comment-hint">
            {w.commentHint}
          </p>
        </>
      )}
      {loses ? (
        <p class="hint" id="sleep-undo-loses">
          {z.leaveComment}
        </p>
      ) : null}
      <div class="actions">
        {more ? null : leaving}
        {conflict && !more && ask.length === 0 ? null : (
          <Button
            key="undo"
            type="submit"
            kind="danger"
            pending={pending === 'send'}
            pendingLabel={onlyStop ? T.states.pending : w.undoing}
            blocked={blockedNow(false) ?? (nothing ? z.nothingElse : null)}
          >
            {onlyStop
              ? z.stopIt
              : !conflict || left === 0
                ? running
                  ? z.stopAll
                  : z.undoAll
                : over.length
                  ? others > 0
                    ? z.undoBoth
                    : more
                      ? z.undoRest
                      : z.undoTicked
                  : others > 0
                    ? z.undoOthers
                    : more
                      ? z.undoApart
                      : z.undoTicked}
          </Button>
        )}
        {more ? leaving : null}
        <Button kind="quiet" onClick={onClose}>
          {w.cancel}
        </Button>
      </div>
    </form>
  )
}

// The button and its dialog. `onSaid`: what it did, in words, for the place that keeps the keyboard afterwards.
export function UndoSleep({
  slug,
  sleep,
  onSaid,
}: {
  slug: string
  sleep: SleepTold
  onSaid: (text: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  // Undoing one that an agent is doing ends it: the person is told so, and it is how they stop one that goes wrong.
  const running = sleep.state === 'open'
  const onlyStop = running && !sleep.undoable
  return (
    <>
      <Button blocked={blockedNow(false)} onClick={() => setOpen(true)}>
        {onlyStop ? z.stopOnly : running ? z.stop : z.undo}
      </Button>
      <Dialog
        open={open}
        title={onlyStop ? z.stopOnlyTitle : running ? z.stopTitle : z.undoTitle}
        onClose={() => setOpen(false)}
        locked={pending}
      >
        <Dialogue
          slug={slug}
          sleep={sleep}
          onClose={() => setOpen(false)}
          onPending={setPending}
          onDone={(a) => {
            setOpen(false)
            sleepUndone(slug)
            onSaid(said(a))
          }}
        />
      </Dialog>
    </>
  )
}
