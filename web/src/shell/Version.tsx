// The version, on every screen (rsc-updates). Who: everyone signed in. Jobs: know which version runs; learn
// that a newer one is published without going to look for it; and, for the administration, reach the button in one click.
// Done when: the foot of the side bar says it in words. Three states, the first that holds: this page is older than what
// the server runs now (it was updated while the page was open: one click reloads it), a newer version is published, or
// just the version. Nobody is interrupted: it is an entry of the side bar, never a window or a band.
import { useEffect } from 'preact/hooks'
import { useLocation } from 'preact-iso'
import { type Me, me as meResource, online } from '../session.ts'
import { T } from '../text.ts'
import { Icon } from '../ui/icons.tsx'

// The person is asked again on every move (app.tsx); a tab left open on one screen asks by itself this often.
const ASK_MS = 30 * 60_000

// The version the server ran when this page was loaded.
let loadedWith: string | null = null
export function movedTo(who: Me): string | null {
  const now = who.installation.version?.installed ?? null
  loadedWith ??= now
  return now !== null && now !== loadedWith ? now : null
}

export function useVersionWatch(): void {
  useEffect(() => {
    let last = Date.now()
    const ask = () => {
      if (document.visibilityState !== 'visible' || !online.value || Date.now() - last < ASK_MS) return
      last = Date.now()
      void meResource().reload()
    }
    const tick = setInterval(ask, 60_000)
    document.addEventListener('visibilitychange', ask)
    return () => {
      clearInterval(tick)
      document.removeEventListener('visibilitychange', ask)
    }
  }, [])
}

function Two({ first, second }: { first: string; second: string }) {
  return (
    <span class="rail-label two">
      <span class="version-first">{first}</span> <span class="version-second">{second}</span>
    </span>
  )
}

export function VersionLink({ me }: { me: Me }) {
  const { path } = useLocation()
  const v = me.installation.version
  if (!v) return null
  const moved = movedTo(me)
  if (moved)
    return (
      <button type="button" class="rail-item rail-version news" onClick={() => location.reload()}>
        <Icon name="version" />
        <Two first={T.version.reload} second={T.version.updatedTo(moved)} />
        <span class="rail-dot" aria-hidden="true" />
      </button>
    )
  const news = v.newer && v.latest
  // Where there is little room the figure says it, and the word is for who hears it.
  const [before, after] = T.version.is(v.installed).split(v.installed)
  return (
    <a
      class={`rail-item rail-version${news ? ' news' : ''}`}
      href="/version"
      aria-current={path === '/version' ? 'page' : undefined}
    >
      <Icon name="version" />
      {v.newer && v.latest ? (
        <Two
          first={me.account.isAdmin ? T.admin.updateTo(v.latest) : T.version.isOut(v.latest)}
          second={T.version.youHave(v.installed)}
        />
      ) : (
        <span class="rail-label">
          <span class="rail-word">{before}</span>
          {v.installed}
          {after}
        </span>
      )}
      {news ? <span class="rail-dot" aria-hidden="true" /> : null}
    </a>
  )
}
