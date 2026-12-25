// An invitation nobody has used yet, in the panel: what it gives, until when, and its link. The server keeps no copy of
// a link, so copying one means making a new one, and the one before stops working: said before it is pressed.
import { useLayoutEffect, useState } from 'preact/hooks'
import type { ApiError } from '../../api/client.ts'
import { api } from '../../api/index.ts'
import { ago } from '../../lib/brains.ts'
import type { Row } from '../../lib/people.ts'
import { branding } from '../../session.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { Dialog } from '../../ui/Dialog.tsx'
import { FormAlert } from '../../ui/states.tsx'
import { blocked, Said, useSaid } from '../admin/parts.tsx'
import { changed } from './data.ts'
import { type Late, useHere, useSaving } from './late.tsx'
import { type Link, LinkBox, type Links } from './links.tsx'
import { PanelPart, WhoHead } from './Person.tsx'
import { BrainChip } from './parts.tsx'
import { Side } from './Side.tsx'

const P = T.people

export type Invited = {
  id: string
  email: string
  link: string
  expiresAt: string
  mailed: boolean
  mailError: string | null
}
export const linkOf = (i: Invited, canMail: boolean): Link => ({
  of: i.id,
  title: P.inviteFor(i.email),
  who: i.email,
  link: i.link,
  note: P.linkUntil(T.dateTime(i.expiresAt)),
  ...(i.mailError && canMail ? { problem: P.mailFailed(i.mailError) } : {}),
})

export function InvitedPanel({
  row,
  links,
  land,
  mayResend,
  late,
  onClose,
  onGone,
}: {
  row: Row
  links: Links
  land: number
  // A curator whose installation no longer lets curators invite may still withdraw what they sent.
  mayResend: boolean
  late: Late
  onClose: () => void
  onGone: (said: string) => void
}) {
  const said = useSaid()
  const saving = useSaving(row.id)
  const here = useHere(row.id)
  const [error, setError] = useState<ApiError | null>(null)
  const [asking, setAsking] = useState(false)
  // As it is drawn, as in Person.tsx.
  useLayoutEffect(() => {
    said.say(null)
    setError(null)
    setAsking(false)
  }, [row.id])
  const inv = row.invitation
  if (!inv) return null
  const mail = branding().data.value?.canSendMail !== false
  const link = links.of(row.id)
  const failed = (e: unknown) => (here(row.id) ? setError(e as ApiError) : late.fail(row.name, e as ApiError))
  const resend = async () => {
    saving.start('resend')
    setError(null)
    said.say(null)
    try {
      const out = await api.call<{ invitation: Invited }>('inviteResend', { path: { id: row.id } })
      links.put([linkOf(out.invitation, mail)])
      await changed(false)
      const done = out.invitation.mailed ? P.sentAgain(row.name) : P.linkMade(row.name)
      if (!here(row.id)) return late.say(done)
      said.say(done)
      requestAnimationFrame(() => document.getElementById(`copy-${row.id}`)?.focus())
    } catch (e) {
      failed(e)
    } finally {
      saving.end('resend')
    }
  }
  const withdraw = async () => {
    setAsking(false)
    saving.start('withdraw')
    setError(null)
    try {
      await api.call('inviteWithdraw', { path: { id: row.id } })
      links.drop(row.id)
      await changed(false)
      onGone(P.withdrawn(row.name))
    } catch (e) {
      failed(e)
    } finally {
      saving.end('withdraw')
    }
  }
  return (
    <Side title={row.name} land={land} onClose={onClose} head={<WhoHead row={row} />}>
      <div class="who-facts">
        <p>
          {row.state === 'expired'
            ? P.inviteEnded(T.dateTime(inv.expiresAt))
            : inv.linkEnded
              ? P.linkGone
              : P.inviteWorks(T.dateTime(inv.expiresAt))}
        </p>
        <p class="meta">{P.invitedLead(inv.invitedBy, ago(inv.createdAt) ?? '')}</p>
      </div>
      <Said text={said.said} id="people-said" focus={said.focus} />
      <FormAlert error={error} />
      <PanelPart title={P.willJoin}>
        {row.brains.length ? (
          <p class="chips-line">
            {row.brains.map((b) => (
              <BrainChip key={b.slug} b={b} />
            ))}
          </p>
        ) : (
          <p class="muted">{P.joinsNothing}</p>
        )}
        {inv.isAdmin ? <p>{P.joinsAdmin}</p> : inv.canCreateBrains ? <p>{P.joinsCreates}</p> : null}
      </PanelPart>
      <PanelPart title={P.link} lead={mail ? P.linkHowMail : P.linkHow}>
        {link ? <LinkBox x={link} onDone={() => links.drop(row.id)} /> : null}
        <div class="actions">
          {mayResend ? (
            <Button
              pending={saving.has('resend')}
              pendingLabel={T.states.pending}
              blocked={blocked()}
              aria-label={mail ? P.resendMailFor(row.name) : P.resendFor(row.name)}
              onClick={() => void resend()}
            >
              {mail ? P.resendMail : P.resend}
            </Button>
          ) : null}
          <Button
            kind="quiet"
            pending={saving.has('withdraw')}
            pendingLabel={T.states.pending}
            blocked={blocked()}
            onClick={() => setAsking(true)}
          >
            {P.withdrawShort}
          </Button>
        </div>
      </PanelPart>
      <Dialog open={asking} title={P.withdrawTitle} onClose={() => setAsking(false)}>
        <p>{P.withdrawLead(row.name)}</p>
        <div class="actions">
          <Button kind="danger" onClick={() => void withdraw()}>
            {P.withdrawShort}
          </Button>
          <Button kind="quiet" onClick={() => setAsking(false)}>
            {P.withdrawKeep}
          </Button>
        </div>
      </Dialog>
    </Side>
  )
}
