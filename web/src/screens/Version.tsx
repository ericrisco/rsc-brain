// Which version runs, and how to move to a newer one (rsc-updates). Who: everyone signed in, from the foot
// of the side bar. Jobs: a member learns what runs and who updates it; an administrator updates with one button, or
// learns the one command that turns the button on. Done when: «Updated from X to Y.» Risk: the updater controls Docker on
// the server, so it is turned on there, by a person who reads that first, and never from here.
import { useFresh } from '../api/fresh.ts'
import { localWhen } from '../lib/admin.ts'
import { ago } from '../lib/brains.ts'
import { type Me, me } from '../session.ts'
import { movedTo } from '../shell/Version.tsx'
import { T } from '../text.ts'
import { Button } from '../ui/Button.tsx'
import { CommandBlock } from '../ui/CommandBlock.tsx'
import { ErrorState, Skeleton } from '../ui/states.tsx'
import { Release, systemResource } from './admin/Installation.tsx'

const V = T.version
const A = T.admin

function ForMember({ who }: { who: Me }) {
  const v = who.installation.version
  if (!v) return <p>{V.unknown}</p>
  const admins = who.installation.admins ?? []
  return (
    <>
      <p>
        <strong>
          {v.newer && v.latest
            ? A.releaseNewer(v.installed, v.latest)
            : v.latest === v.installed
              ? A.releaseNewest(v.installed)
              : A.releaseRunning(v.installed)}
        </strong>
      </p>
      {v.newer ? <p>{admins.length ? V.whoUpdates(admins) : V.anAdmin}</p> : null}
      {v.checkedAt ? (
        <p class="meta">{A.releaseChecked(ago(v.checkedAt) ?? localWhen(v.checkedAt))}</p>
      ) : null}
    </>
  )
}

function ForAdmin() {
  const r = systemResource()
  useFresh(r)
  const s = r.data.value
  if (!s)
    return r.error.value ? (
      <ErrorState error={r.error.value} onRetry={() => void r.reload()} focus={false} />
    ) : (
      <Skeleton rows={3} />
    )
  if (!s.release) return <p>{A.releaseRunning(`v${s.version}`)}</p>
  return <Release r={s.release} update={s.update} reload={() => void r.reload()} page />
}

function TurnOn() {
  const s = systemResource().data.value
  if (s?.update?.mode !== 'off') return null
  return (
    <section class="card pad version-on" aria-labelledby="version-on">
      <h2 class="section-title" id="version-on">
        {V.onTitle}
      </h2>
      <p>{V.onLead}</p>
      <CommandBlock block={{ title: V.onServer, text: 'sh rsc-brain.sh web-updates enable' }} />
      <p class="meta">{V.onRisk}</p>
    </section>
  )
}

export function VersionPage() {
  const who = me().data.value
  if (!who) return <Skeleton rows={3} />
  const moved = movedTo(who)
  return (
    <>
      <div class="title-row">
        <h1 class="title">{V.title}</h1>
      </div>
      {moved ? (
        <div class="card pad version-moved" role="status">
          <p>{V.movedLead(moved)}</p>
          <div class="actions">
            <Button kind="primary" onClick={() => location.reload()}>
              {V.reload}
            </Button>
          </div>
        </div>
      ) : null}
      <section class="card pad" aria-label={V.title}>
        {who.account.isAdmin ? <ForAdmin /> : <ForMember who={who} />}
      </section>
      {who.account.isAdmin ? <TurnOn /> : null}
    </>
  )
}
