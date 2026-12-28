// The panel beside the list: what was picked, or the invitation. On a wide window it is part of the page and the list
// stays in use (picking another person changes it); on a narrow one it covers the page, and the browser keeps the
// keyboard inside. Esc closes it in both.
import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { T } from '../../text.ts'
import { Icon } from '../../ui/icons.tsx'
import { NotedHere, NotRead } from './late.tsx'

export const BESIDE = '(min-width: 1100px)'

export function Side({
  title,
  onClose,
  children,
  head,
  foot,
  land,
}: {
  title: string
  onClose: () => void
  head?: ComponentChildren
  children: ComponentChildren
  foot?: ComponentChildren
  // Changes when the keyboard should go to the panel: a new one opened on purpose, not one only passed over.
  land: number
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => {
    const d = ref.current
    if (!d) return
    const mq = matchMedia(BESIDE)
    let moving = false
    const place = () => {
      moving = d.open
      if (d.open) d.close()
      const had = document.activeElement
      if (mq.matches) {
        d.show()
        // Shown beside the list, it does not take the keyboard by itself.
        if (had instanceof HTMLElement && had !== document.body) had.focus({ preventScroll: true })
      } else d.showModal()
    }
    const closed = () => {
      // The browser's own close (Esc on a covered page); not the one of moving between both places.
      if (moving) moving = false
      else if (!d.open) close.current()
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || d.matches(':modal')) return
      if (document.querySelector('dialog:modal')) return
      e.preventDefault()
      close.current()
    }
    // A press beside it, where it covers the page, closes it too.
    const beside = (e: MouseEvent) => {
      if (e.target === d && d.matches(':modal')) d.close()
    }
    place()
    d.addEventListener('click', beside)
    mq.addEventListener('change', place)
    d.addEventListener('close', closed)
    document.addEventListener('keydown', esc)
    return () => {
      mq.removeEventListener('change', place)
      d.removeEventListener('close', closed)
      d.removeEventListener('click', beside)
      document.removeEventListener('keydown', esc)
    }
  }, [])
  // As it is drawn, not a moment after: by then the person may be somewhere in the panel already.
  useLayoutEffect(() => {
    if (!land) return
    // The box to type in, when the panel is for that; otherwise its title.
    const at = ref.current?.querySelector<HTMLElement>('input[data-land]')
    ;(at ?? ref.current?.querySelector<HTMLElement>('[data-land]'))?.focus({ preventScroll: true })
  }, [land])
  return (
    <dialog ref={ref} class="side" aria-labelledby="side-title">
      <header class="side-head">
        {head ?? (
          <h2 id="side-title" tabIndex={-1} data-land>
            {title}
          </h2>
        )}
        <button type="button" class="button quiet side-close" aria-label={T.help.close} onClick={onClose}>
          <Icon name="close" size={20} />
        </button>
      </header>
      <div class="side-body">
        <NotedHere />
        <NotRead />
        {children}
      </div>
      {foot ? <footer class="side-foot">{foot}</footer> : null}
    </dialog>
  )
}
