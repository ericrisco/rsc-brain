// Stale-while-revalidate for a screen: what a resource already holds shows at once, and the screen asks
// for it again when it mounts, since it may have changed while the person was elsewhere in the web. A
// resource made by this mount is not asked twice, even when its first answer came back before the screen
// looked (it would count as a second read of a page).
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks'
import { type Resource, wantsFresh } from './resource.ts'

export function useFresh(r: Resource<unknown>): void {
  // Looked at as soon as it is on screen: a screen left before its effects ran saw it too, and it is not taken for new when it
  // is come back to later.
  const wants = useRef(false)
  useLayoutEffect(() => {
    wants.current = wantsFresh(r)
  }, [r.key])
  useEffect(() => {
    // Not once more when another part of the screen, which shows it too, has just asked.
    if (wants.current && !r.loading.value) void r.reload()
  }, [r.key])
}
