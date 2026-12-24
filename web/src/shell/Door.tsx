// The frame of the screens before a session: sign in, first run, invitation, reset. At the left the living brain,
// from edge to edge, with the installation's name over it and one sentence under it; at the right the form, in a
// panel that stops growing. On a narrow screen the brain is a band on top. The form comes first in the page: the
// scene loads after it and never moves it. `brand={false}`: the logo is not a link (the first-time setup, where
// there is nowhere else to go). `signedIn`: the logo leads home, not to sign in. `quiet`: only the panel, while it
// is not known yet whether the person has a session, so somebody who has one never loads the scene.
import type { ComponentChildren } from 'preact'
import { T } from '../text.ts'
import { Brand } from '../ui/Brand.tsx'
import { LanguagePicker } from '../ui/LanguagePicker.tsx'
import { OfflineStrip } from '../ui/states.tsx'
import { DoorScene } from './DoorScene.tsx'
import { HelpDialog } from './HelpDialog.tsx'
import { Keyboard } from './Keyboard.tsx'
import { helpOpen } from './keys.ts'

export function Door({
  children,
  wide,
  brand = true,
  signedIn = false,
  quiet = false,
}: {
  children: ComponentChildren
  wide?: boolean
  brand?: boolean
  signedIn?: boolean
  quiet?: boolean
}) {
  return (
    <div class={`door${quiet ? ' quiet' : ''}`}>
      <header class="door-bar">
        <Brand href={brand ? (signedIn ? '/' : '/sign-in') : null} />
        <LanguagePicker variant="door" />
      </header>
      <main id="main">
        <OfflineStrip />
        <div class={`door-card${wide ? ' wide' : ''}`}>{children}</div>
      </main>
      <footer>
        <span>{T.product}</span>
        <button type="button" class="linkish keyboard-only" onClick={() => (helpOpen.value = true)}>
          {T.shell.shortcuts}
        </button>
      </footer>
      {quiet ? null : <DoorScene />}
      <Keyboard signedIn={false} brain={null} />
      <HelpDialog signedIn={false} inBrain={false} />
    </div>
  )
}
