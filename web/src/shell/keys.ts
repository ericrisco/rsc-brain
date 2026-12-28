// Whether the search is open, shared by the button of the side bar and the places that lead to it.
import { signal } from '@preact/signals'

export const searchOpen = signal(false)
// Words to look for as the search opens, from a place that found nothing with them.
export const searchFor = signal('')
