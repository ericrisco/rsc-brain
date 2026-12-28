// The routes of the web (spec B6 «Mapa de la web»). Before a session: sign in, first run, invitation,
// reset. With one: the shell around home and each brain. Until the first-time setup is done, everything
// leads to it.

import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { LocationProvider, Route, Router, useLocation } from 'preact-iso'
import { api, forgetSession, goTo } from './api/index.ts'
import { invalidate } from './api/resource.ts'
import { signInPath } from './lib/nav.ts'
import { useScreenTitle } from './lib/screen.ts'
import { Activity } from './screens/Activity.tsx'
import { AdminServices } from './screens/admin/Admin.tsx'
import { AdminAudit } from './screens/admin/Audit.tsx'
import { AdminEmail } from './screens/admin/Email.tsx'
import { AdminBranding, AdminLimits, AdminSystem } from './screens/admin/Installation.tsx'
import { AdminMeaning } from './screens/admin/Meaning.tsx'
import { Brain, brainResource } from './screens/Brain.tsx'
import { Connect } from './screens/Connect.tsx'
import { HealthScreen } from './screens/Health.tsx'
import { Home } from './screens/Home.tsx'
import { Invite } from './screens/Invite.tsx'
import { JournalAbout } from './screens/journal/About.tsx'
import { JournalCorrect } from './screens/journal/Correct.tsx'
import { JournalEntry } from './screens/journal/Entry.tsx'
import { JournalConflicts, JournalForgotten, JournalToReview } from './screens/journal/Lists.tsx'
import { JournalSession } from './screens/journal/Session.tsx'
import { JournalSessions } from './screens/journal/Sessions.tsx'
import { MembersScreen } from './screens/Members.tsx'
import { MemoryHealthScreen } from './screens/MemoryHealth.tsx'
import { NotFound } from './screens/NotFound.tsx'
import { People } from './screens/People.tsx'
import { Profile } from './screens/Profile.tsx'
import { ProposalsInbox } from './screens/proposals/Inbox.tsx'
import { ProposalScreen } from './screens/proposals/Proposal.tsx'
import { Queue } from './screens/queue/Queue.tsx'
import { Reset } from './screens/Reset.tsx'
import { ChangeScreen } from './screens/review/Change.tsx'
import { changeHref } from './screens/review/data.ts'
import { BrainSettings } from './screens/Settings.tsx'
import { Setup } from './screens/Setup.tsx'
import { SignIn } from './screens/SignIn.tsx'
import { VersionPage } from './screens/Version.tsx'
import { Words } from './screens/Words.tsx'
import { logHref } from './screens/wiki/common.tsx'
import { WikiDecisions } from './screens/wiki/Decisions.tsx'
import { WikiGraph } from './screens/wiki/Graph.tsx'
import { WikiLibrary } from './screens/wiki/Library.tsx'
import { WikiLog } from './screens/wiki/Log.tsx'
import { WikiNewPage } from './screens/wiki/NewPage.tsx'
import { screenKey, WikiPage } from './screens/wiki/Page.tsx'
import { branding, installationName, isSignedOut, keyPending, type Me, me } from './session.ts'
import { Door } from './shell/Door.tsx'
import { type BrainNav, Shell } from './shell/Shell.tsx'
import { ErrorState, Skeleton } from './ui/states.tsx'

const DOORS = ['/sign-in', '/setup', '/invite', '/reset']

// The brain an address is in; undefined when its name is not a valid escape (a broken link), which is
// a page that does not exist, never a blank page.
function brainOf(path: string): string | null | undefined {
  const m = /^\/b\/([^/]+)/.exec(path)
  if (!m?.[1]) return null
  try {
    return decodeURIComponent(m[1])
  } catch {
    return undefined
  }
}

// Every part of an address must be a valid escape; one that is not is a broken link.
function decodable(path: string): boolean {
  try {
    decodeURIComponent(path)
    return true
  } catch {
    return false
  }
}

function BrainPage({ slug }: { slug?: string }) {
  return <Brain slug={slug ?? ''} />
}

// Each screen of a brain is drawn again from scratch when its brain or page changes (its state belongs
// to the one it shows).
function QueueIndex() {
  return null
}
function MapPage({ slug }: { slug?: string }) {
  return <WikiLibrary key={slug} slug={slug ?? ''} />
}
function NewWikiPage({ slug }: { slug?: string }) {
  return <WikiNewPage key={slug} slug={slug ?? ''} />
}
function DecisionsPage({ slug }: { slug?: string }) {
  return <WikiDecisions key={slug} slug={slug ?? ''} />
}
function GraphPage({ slug }: { slug?: string }) {
  return <WikiGraph key={slug} slug={slug ?? ''} />
}
function LogPage({ slug }: { slug?: string }) {
  return <WikiLog key={slug} slug={slug ?? ''} />
}
function PagePage({ slug, address }: { slug?: string; address?: string }) {
  return <WikiPage key={screenKey(slug ?? '', address ?? '')} slug={slug ?? ''} address={address ?? ''} />
}

function SessionsPage({ slug }: { slug?: string }) {
  return <JournalSessions key={slug} slug={slug ?? ''} />
}
function SessionPage({ slug, id }: { slug?: string; id?: string }) {
  return <JournalSession key={`${slug}/${id}`} slug={slug ?? ''} id={id ?? ''} />
}
function EntryPage({ slug, id }: { slug?: string; id?: string }) {
  return <JournalEntry key={`${slug}/${id}`} slug={slug ?? ''} id={id ?? ''} />
}
function ConflictsPage({ slug }: { slug?: string }) {
  return <JournalConflicts key={slug} slug={slug ?? ''} />
}
function ForgottenPage({ slug }: { slug?: string }) {
  return <JournalForgotten key={slug} slug={slug ?? ''} />
}
function ToReviewPage({ slug }: { slug?: string }) {
  return <JournalToReview key={slug} slug={slug ?? ''} />
}
function CorrectPage({ slug }: { slug?: string }) {
  return <JournalCorrect key={slug} slug={slug ?? ''} />
}

function InboxPage({ slug }: { slug?: string }) {
  return <ProposalsInbox key={slug} slug={slug ?? ''} />
}
function ProposalPage({ slug, id }: { slug?: string; id?: string }) {
  return <ProposalScreen key={`${slug}/${id}`} slug={slug ?? ''} id={id ?? ''} />
}

// The addresses of «Review later», gone in v0.16: the list is the log now, and a change is a line of it. They are in
// emails, notes and bookmarks, so they go on leading somewhere, without staying behind «Back».
function OldReviewPage({ slug, id }: { slug?: string; id?: string }) {
  const { route } = useLocation()
  const to = id ? changeHref(slug ?? '', id) : logHref(slug ?? '')
  useEffect(() => route(to, true), [to])
  return <Skeleton rows={4} />
}
function ChangePage({ slug, id }: { slug?: string; id?: string }) {
  return <ChangeScreen key={`${slug}/${id}`} slug={slug ?? ''} id={id ?? ''} />
}

function AboutPage({ slug }: { slug?: string }) {
  return <JournalAbout key={slug} slug={slug ?? ''} />
}
function ActivityPage({ slug }: { slug?: string }) {
  return <Activity key={slug} slug={slug ?? ''} />
}
function HealthPage({ slug }: { slug?: string }) {
  return <HealthScreen key={slug} slug={slug ?? ''} />
}
function MemoryPage({ slug }: { slug?: string }) {
  return <MemoryHealthScreen key={slug} slug={slug ?? ''} />
}
function MembersPage({ slug }: { slug?: string }) {
  return <MembersScreen key={slug} slug={slug ?? ''} />
}
// Who is in the brain was a tab of the settings: its address there leads to its section.
function OldMembersPage({ slug }: { slug?: string }) {
  const { route } = useLocation()
  useEffect(() => route(`/b/${encodeURIComponent(slug ?? '')}/members`, true), [])
  return null
}
function SettingsAgentsPage({ slug }: { slug?: string }) {
  return <BrainSettings key={slug} slug={slug ?? ''} tab="agents" />
}
function SettingsMemoryPage({ slug }: { slug?: string }) {
  return <BrainSettings key={slug} slug={slug ?? ''} tab="memory" />
}
function SettingsHealthPage({ slug }: { slug?: string }) {
  return <BrainSettings key={slug} slug={slug ?? ''} tab="health" />
}
function SettingsImportPage({ slug }: { slug?: string }) {
  return <BrainSettings key={slug} slug={slug ?? ''} tab="import" />
}
function SettingsArchivePage({ slug }: { slug?: string }) {
  return <BrainSettings key={slug} slug={slug ?? ''} tab="archive" />
}
function AdminHome() {
  const { route } = useLocation()
  useEffect(() => route('/admin/services', true), [])
  return null
}
// The people and the invitations of the administration are in the people manager: their addresses lead to it.
function OldPeople() {
  const { route } = useLocation()
  useEffect(() => route('/people', true), [])
  return null
}
function OldInvitations() {
  const { route } = useLocation()
  useEffect(() => route('/people?state=invited', true), [])
  return null
}

function SignedIn() {
  const { path, url, route } = useLocation()
  const who = me()
  const slug = brainOf(path)
  // The brain is asked for only once the person is known (a 401 there would race the one of /v1/me).
  const brain = slug && who.data.value ? brainResource(slug).data.value?.brain : undefined
  const broken = slug === undefined || !decodable(path)
  const nav: BrainNav | null = brain ? { slug: brain.slug, name: brain.name, role: brain.role } : null
  useEffect(() => {
    if (isSignedOut(who.error.value)) route(signInPath(url), true)
  }, [who.error.value])
  // Screens already loaded show what they hold without asking the server again; so on every move the
  // session is checked (one small GET /v1/me), and one revoked meanwhile leads to sign-in at once,
  // instead of after the next thing the person sends. Not on arrival: the first "who am I" does it.
  const arrived = useRef(true)
  useEffect(() => {
    if (arrived.current) {
      arrived.current = false
      return
    }
    // A brain that was refused may be open to the person now: then all of it is asked for again.
    const of = slug ? brainResource(slug) : undefined
    if (of?.error.value && !of.loading.value)
      void of.reload().then(() => {
        if (!of.error.value) invalidate(`brain:${slug}:`)
      })
    api.call<Me>('me').then(
      (m) => {
        who.data.value = m
      },
      // A 401 already led to sign-in (the client does it); offline or an error keeps the screen as it is.
      () => {},
    )
  }, [path])
  const m = who.data.value
  // Somebody else signed in, in another tab: nothing of the person before is for them, on screen nor kept.
  const id = m?.account.id
  const last = useRef(id)
  const [, again] = useState(0)
  useLayoutEffect(() => {
    if (!id) return
    if (last.current && last.current !== id) {
      forgetSession()
      again((n) => n + 1)
    }
    last.current = id
  }, [id])
  if (!m) {
    if (who.error.value && !isSignedOut(who.error.value)) {
      return (
        <Door quiet>
          <ErrorState error={who.error.value} onRetry={() => void who.reload()} />
        </Door>
      )
    }
    return (
      <Door quiet>
        <Skeleton rows={2} />
      </Door>
    )
  }
  return (
    <Shell me={m} brain={nav}>
      {broken ? (
        <NotFound />
      ) : (
        <Router>
          <Route path="/" component={Home} />
          <Route path="/review" component={QueueIndex} />
          <Route path="/b/:slug" component={BrainPage} />
          <Route path="/b/:slug/proposals" component={InboxPage} />
          <Route path="/b/:slug/proposals/:id" component={ProposalPage} />
          <Route path="/b/:slug/review-later" component={OldReviewPage} />
          <Route path="/b/:slug/review-later/:id" component={OldReviewPage} />
          <Route path="/b/:slug/wiki" component={MapPage} />
          <Route path="/b/:slug/wiki/new" component={NewWikiPage} />
          <Route path="/b/:slug/wiki/decisions" component={DecisionsPage} />
          <Route path="/b/:slug/wiki/log" component={LogPage} />
          <Route path="/b/:slug/wiki/log/:id" component={ChangePage} />
          <Route path="/b/:slug/wiki/graph" component={GraphPage} />
          <Route path="/b/:slug/pages/:address+" component={PagePage} />
          <Route path="/b/:slug/journal" component={SessionsPage} />
          <Route path="/b/:slug/journal/sessions/:id" component={SessionPage} />
          <Route path="/b/:slug/journal/entries/:id" component={EntryPage} />
          <Route path="/b/:slug/journal/conflicts" component={ConflictsPage} />
          <Route path="/b/:slug/journal/forgotten" component={ForgottenPage} />
          <Route path="/b/:slug/journal/to-review" component={ToReviewPage} />
          <Route path="/b/:slug/journal/correct" component={CorrectPage} />
          <Route path="/b/:slug/journal/about" component={AboutPage} />
          <Route path="/b/:slug/activity" component={ActivityPage} />
          <Route path="/b/:slug/health" component={HealthPage} />
          <Route path="/b/:slug/memory" component={MemoryPage} />
          <Route path="/b/:slug/members" component={MembersPage} />
          <Route path="/b/:slug/settings" component={SettingsAgentsPage} />
          <Route path="/b/:slug/settings/members" component={OldMembersPage} />
          <Route path="/b/:slug/settings/agents" component={SettingsAgentsPage} />
          <Route path="/b/:slug/settings/memory" component={SettingsMemoryPage} />
          <Route path="/b/:slug/settings/health" component={SettingsHealthPage} />
          <Route path="/b/:slug/settings/import" component={SettingsImportPage} />
          <Route path="/b/:slug/settings/archive" component={SettingsArchivePage} />
          <Route path="/review" component={Queue} />
          <Route path="/people" component={People} />
          <Route path="/admin" component={AdminHome} />
          <Route path="/admin/people" component={OldPeople} />
          <Route path="/admin/invitations" component={OldInvitations} />
          <Route path="/admin/services" component={AdminServices} />
          <Route path="/admin/email" component={AdminEmail} />
          <Route path="/admin/meaning" component={AdminMeaning} />
          <Route path="/admin/limits" component={AdminLimits} />
          <Route path="/admin/audit" component={AdminAudit} />
          <Route path="/admin/system" component={AdminSystem} />
          <Route path="/admin/branding" component={AdminBranding} />
          <Route path="/profile" component={Profile} />
          <Route path="/profile/security" component={Profile} />
          <Route path="/profile/agents" component={Profile} />
          <Route path="/profile/tokens" component={Profile} />
          <Route path="/profile/notices" component={Profile} />
          <Route path="/connect" component={Connect} />
          <Route path="/words" component={Words} />
          <Route path="/version" component={VersionPage} />
          <Route default component={NotFound} />
        </Router>
      )}
    </Shell>
  )
}

function Routes() {
  const { path, route } = useLocation()
  const b = branding()
  useScreenTitle(path, installationName(b.data.value))
  useEffect(() => {
    const g = goTo.value
    if (g) {
      goTo.value = null
      route(g.to, g.replace)
    }
  }, [goTo.value])
  const setupRequired = b.data.value?.setupRequired === true
  // The installation key of the setup is on screen and not yet saved: the person stays on it (it is shown once).
  const held = keyPending.value
  useEffect(() => {
    if (setupRequired && path !== '/setup') route('/setup', true)
    else if (held && path !== '/setup') route('/setup', true)
  }, [setupRequired, held, path])
  if (held) return <Setup />
  if (setupRequired && path !== '/setup') return null
  // Whether the installation is set up is asked first: asking who is signed in before it is would only be
  // refused (503 setup_required) and logged as an error.
  if (path !== '/setup' && b.data.value === undefined && !b.error.value)
    return (
      <Door brand={false} quiet={!DOORS.includes(path)}>
        <Skeleton rows={2} />
      </Door>
    )
  if (path === '/sign-in') return <SignIn />
  if (path === '/setup') return <Setup />
  if (path === '/invite') return <Invite />
  if (path === '/reset') return <Reset />
  if (DOORS.some((d) => path.startsWith(`${d}/`))) return <NotFoundDoor />
  return <SignedIn />
}

function NotFoundDoor() {
  return (
    <Door>
      <NotFound />
    </Door>
  )
}

export function App() {
  return (
    <LocationProvider>
      <Routes />
    </LocationProvider>
  )
}
