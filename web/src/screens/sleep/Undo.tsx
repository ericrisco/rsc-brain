// Undoing a whole Sleep, asked first in a dialog (spec rsc-brain-sleep, S9): with a comment that teaches the agent if the
// person wants. One under way is stopped with it, and also when it has nothing to undo yet. When something changed after it, nothing is undone yet: the person ticks the pages to undo anyway, and undoes
// the others with the same button, which says whether those ticked go too. What cannot go back at all is said, with why.
import { useRef, useState } from 'preact/hooks'
import type { ApiError } from '../../api/client.ts'
import { api } from '../../api/index.ts'
import {
  gaveBack,
  inTheWay,
  type NotUndone,
  type SleepStatus,
  type SleepStopped,
  type SleepTold,
  type SleepUndone,
  textOf,
  whatWent,
} from '../../lib/sleep.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { Dialog } from '../../ui/Dialog.tsx'
import { FormAlert } from '../../ui/states.tsx'
import { blockedNow } from '../wiki/common.tsx'
import { sleepUndone } from './data.ts'

const w = T.review

// `undoable`: whether something of one that was stopped can be undone now. `left`: the person chose to leave it as it is.
// `undone`: somebody undid it since this opened.
type Ended = SleepStopped & { undoable: boolean; left?: boolean; undone: boolean }
const said = (a: SleepUndone | Ended, of: SleepTold): string => {
  if (!('sleep' in a && typeof a.sleep === 'object')) return whatWent(a as SleepUndone, of)
  const z = textOf(of)
  return a.undone
    ? z.undoneMeanwhile
    : a.sleep.state === 'closed'
      ? z.wasOver
      : a.left
        ? z.stoppedLeft
        : a.sleep.pages.changed && a.undoable
          ? z.stoppedChanged(a.sleep.pages.changed)
          : z.stopped
}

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
  const z = textOf(sleep)
  const [comment, setComment] = useState('')
  const [stays, setStays] = useState<NotUndone[]>([])
  const [over, setOver] = useState<string[]>([])
  const [error, setError] = useState<{ message: string; howToProceed?: string } | null>(null)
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
  // Whether anything goes besides the pages ticked: other pages, entries that it joined, or proposals that it returned.
  const apart = sleep.joined > sleep.separated
  const more = others > 0 || apart || gaveBack(sleep) > 0
  const nothing = conflict && !more && over.length === 0
  // Leaving it as it is keeps no comment: it is a correction of what is undone, and nothing is.
  const loses = conflict && running && comment.trim() !== ''
  // Its agent may have changed something since this opened, or a person undone it: whether anything of it can be undone is
  // asked once it is over. With no answer, nothing is said of it.
  const end = async (left = false): Promise<Ended> => {
    const a = await api.call<SleepStopped>('endSleep', { path: { id: sleep.id }, body: {} })
    const undone = Boolean(a.sleep.undoneAt) && a.sleep.undoneAt !== sleep.undoneAt
    if (left || undone || !a.sleep.pages.changed) return { ...a, undoable: false, left, undone }
    // How Sleep is tells of the last Sleep, and of no cleanup that is over: that one is in the log.
    const now =
      sleep.kind === 'cleanup'
        ? await api
            .call<{ sleeps?: Record<string, SleepTold> }>('wikiLog', { path: { slug }, query: { limit: 50 } })
            .then((x) => x.sleeps?.[sleep.id])
            .catch(() => undefined)
        : await api
            .call<SleepStatus>('sleep', { path: { slug } })
            .then((x) => (x.last?.id === sleep.id ? x.last : undefined))
            .catch(() => undefined)
    return { ...a, undone, undoable: now?.undoable ?? false }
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
      } else if (sleep.kind === 'cleanup' && x.status === 403)
        // What the server says to do is for an agent.
        setError({ message: x.message, howToProceed: T.cleanup.askCurator })
      else setError(x)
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
        <p>
          {onlyStop ? z.stopOnlyLead : running ? z.stopLead : z.undoLead}
          {sleep.kind !== 'cleanup' && !onlyStop && gaveBack(sleep) ? ` ${T.cleanup.returnsWait}` : null}
        </p>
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
                      ? (apart ? T.sleep : T.cleanup).undoApart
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
  const z = textOf(sleep)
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
            onSaid(said(a, sleep))
          }}
        />
      </Dialog>
    </>
  )
}
