// The links to give by hand: an invitation, a new password. Each works once and the server shows it once, so it lives
// only in this screen's memory: gone when the person says it is copied, when a newer one replaces it, and when the page
// is put away.
import { useEffect, useState } from 'preact/hooks'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { CopyButton } from '../../ui/CopyButton.tsx'

const P = T.people

export type Link = {
  // The invitation or the person it belongs to.
  of: string
  title: string
  // Who it is for, as «Copy all» writes it.
  who: string
  link: string
  note: string
  // The address it goes to, and what to check of it.
  at?: string
  // What using it does besides, one thing a line.
  does?: string[]
  problem?: string
}
export type Links = {
  of(id: string): Link | undefined
  put(more: Link[]): void
  drop(id: string): void
}

export function useLinks(): Links {
  const [all, setAll] = useState<Link[]>([])
  useEffect(() => {
    const away = () => setAll([])
    window.addEventListener('pagehide', away)
    return () => window.removeEventListener('pagehide', away)
  }, [])
  return {
    of: (id) => all.find((x) => x.of === id),
    put: (more) => setAll((now) => [...more, ...now.filter((x) => !more.some((m) => m.of === x.of))]),
    drop: (id) => setAll((now) => now.filter((x) => x.of !== id)),
  }
}

export function LinkBox({ x, onDone }: { x: Link; onDone?: () => void }) {
  return (
    <section class="link-box" aria-label={x.title}>
      <p class="link-box-title">{x.title}</p>
      {x.problem ? <p class="problem">{x.problem}</p> : null}
      <div class="link-box-row">
        <code>{x.link}</code>
        <CopyButton text={x.link} label={P.copyLink} name={P.copyLinkOf(x.who)} id={`copy-${x.of}`} />
      </div>
      <p class="meta">{x.note}</p>
      {x.at ? <p class="breaks">{x.at}</p> : null}
      {x.does?.map((d) => (
        <p key={d} class="breaks">
          {d}
        </p>
      ))}
      {onDone ? (
        <div class="actions">
          <Button kind="quiet" onClick={onDone}>
            {P.copied}
          </Button>
        </div>
      ) : null}
    </section>
  )
}
