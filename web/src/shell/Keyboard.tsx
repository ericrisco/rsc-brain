// Listens for the shortcuts of lib/shortcuts.ts and does what their visible controls do.

import { useLayoutEffect, useRef } from 'preact/hooks'
import { useLocation } from 'preact-iso'
import { queueHref } from '../lib/queue.ts'
import { createKeymap } from '../lib/shortcuts.ts'
import { helpOpen, isTyping, searchOpen } from './keys.ts'

export function Keyboard({
  signedIn,
  brain,
  canInvite = false,
  curates = false,
}: {
  signedIn: boolean
  brain: string | null
  canInvite?: boolean
  curates?: boolean
}) {
  const { route } = useLocation()
  // Read when a key is pressed, not when the listener was set: the brain arrives with its data, and a
  // shortcut pressed the moment its side bar shows must already know it.
  const now = useRef({ signedIn, brain, route, canInvite, curates })
  now.current = { signedIn, brain, route, canInvite, curates }
  // Before the paint, not after: once the shell shows, its shortcuts already listen.
  useLayoutEffect(() => {
    const map = createKeymap(() => Date.now())
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return
      // Inside a dialog over the page only the dialog's own keys work (Esc closes it).
      if (document.querySelector('dialog:modal') && e.key !== 'Escape') {
        const id = map.handle({
          key: e.key,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          typing: true,
        })
        if (id !== 'search') return
      }
      const id = map.handle({
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        typing: isTyping(e.target),
      })
      if (!id) return
      const { signedIn, brain, route, canInvite, curates } = now.current
      if (id === 'help') {
        e.preventDefault()
        helpOpen.value = true
      } else if (id === 'search' && signedIn) {
        e.preventDefault()
        helpOpen.value = false
        searchOpen.value = true
      } else if (id === 'go-home' && signedIn) {
        route('/')
      } else if (id === 'go-people' && signedIn && canInvite) {
        route('/people')
      } else if (id === 'go-overview' && signedIn && brain) {
        route(`/b/${encodeURIComponent(brain)}`)
      } else if (id === 'go-wiki' && signedIn && brain) {
        route(`/b/${encodeURIComponent(brain)}/wiki`)
      } else if (id === 'find') {
        // The box of the screen that has one, with what it holds selected: typing starts again.
        const box = document.querySelector<HTMLInputElement>('main input[data-find]')
        if (box) {
          e.preventDefault()
          box.focus()
          box.select()
        }
      } else if (id === 'go-graph' && signedIn && brain) {
        route(`/b/${encodeURIComponent(brain)}/wiki/graph`)
      } else if (id === 'go-decisions' && signedIn && brain) {
        route(`/b/${encodeURIComponent(brain)}/wiki/decisions`)
      } else if (id === 'go-log' && signedIn && brain) {
        route(`/b/${encodeURIComponent(brain)}/wiki/log`)
      } else if (id === 'go-journal' && signedIn && brain) {
        route(`/b/${encodeURIComponent(brain)}/journal`)
      } else if (id === 'go-members' && signedIn && brain) {
        route(`/b/${encodeURIComponent(brain)}/members`)
      } else if (id === 'go-proposals' && signedIn && brain) {
        route(`/b/${encodeURIComponent(brain)}/proposals`)
      } else if (id === 'go-queue' && signedIn && curates) {
        route(queueHref())
      } else if (id === 'next' && signedIn) {
        // The next one of the list this proposal was opened from; anywhere else, nothing.
        const next = document.querySelector<HTMLAnchorElement>('main a[data-shortcut="next"]')
        if (next) {
          e.preventDefault()
          route(next.getAttribute('href') ?? '')
        }
      } else if ((id === 'approve' || id === 'return') && signedIn) {
        // `a` goes to «Approve all», which Enter presses, or to what the person chose or wrote, and says why. `r` never sends: it goes to the comment it needs,
        // or to «Return», which Enter presses.
        const b = document.querySelector<HTMLElement>(`main [data-shortcut="${id}"]`)
        if (b) {
          e.preventDefault()
          const needs = b.dataset.needs ? document.getElementById(b.dataset.needs) : null
          if (id === 'approve' && b.dataset.hold) {
            const to = b.dataset.holdTo ? document.getElementById(b.dataset.holdTo) : null
            ;(to ?? b).focus()
            document.dispatchEvent(new CustomEvent('rscb-shortcut-hold', { detail: b.dataset.hold }))
          } else if (id === 'approve' && b.getAttribute('aria-disabled') !== 'true') b.click()
          else if (b.getAttribute('aria-disabled') === 'true' && needs) needs.focus()
          else b.focus()
        }
      } else if (id === 'edit' && signedIn) {
        // What "Edit" above a page does; on a page that has no Edit (not a curator), nothing.
        const edit = document.querySelector<HTMLAnchorElement>('main a[data-view="edit"]')
        if (edit) {
          e.preventDefault()
          route(edit.getAttribute('href') ?? '')
        }
      }
    }
    window.addEventListener('keydown', onKey)
    document.documentElement.dataset.keys = 'on'
    return () => {
      window.removeEventListener('keydown', onKey)
      delete document.documentElement.dataset.keys
    }
  }, [])
  return null
}
