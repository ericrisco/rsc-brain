// The keyboard shortcuts of the web (spec B6 «Accesibilidad, teclado», CA20). Each names the visible
// control that does the same: a shortcut is a faster route, never the only one. The keymap is a small
// state machine, kept free of the DOM so it is tested on its own.
export type Shortcut = {
  id:
    | 'search'
    | 'help'
    | 'find'
    | 'go-home'
    | 'go-overview'
    | 'go-wiki'
    | 'go-graph'
    | 'go-decisions'
    | 'go-log'
    | 'go-journal'
    | 'go-members'
    | 'go-people'
    | 'go-proposals'
    | 'go-queue'
    | 'next'
    | 'edit'
    | 'approve'
    | 'parts'
    | 'seen'
    | 'decide'
    | 'return'
  keys: string[]
  label: string
  // The visible control that does the same, as the person sees it.
  control: string
  // Only inside a brain.
  inBrain?: true
  // Only for whoever may invite people.
  invite?: true
  // Only for whoever curates a brain.
  curates?: true
}

export const SHORTCUTS: Shortcut[] = [
  {
    id: 'search',
    keys: ['⌘ K', 'Ctrl K'],
    label: 'Search your brains',
    control: 'The "Search" button in the side bar',
  },
  {
    id: 'help',
    keys: ['?'],
    label: 'Show this list',
    control: '"Help" in the side bar, or "Keyboard shortcuts" in the account menu',
  },
  {
    id: 'go-home',
    keys: ['g', 'h'],
    label: 'Go home',
    control: 'The logo at the top of the side bar, or "All brains"',
  },
  {
    id: 'go-people',
    keys: ['g', 'p'],
    label: 'Go to People',
    control: '"People" in the side bar or the account menu',
    invite: true,
  },
  {
    id: 'go-overview',
    keys: ['g', 'o'],
    label: 'Go to the overview of this brain',
    control: '"Overview" in the side bar',
    inBrain: true,
  },
  {
    id: 'go-wiki',
    keys: ['g', 'w'],
    label: 'Go to the pages of this brain’s wiki',
    control: '"Pages" in the side bar',
    inBrain: true,
  },
  {
    id: 'find',
    keys: ['/'],
    label: 'Look for a page, in the pages of the wiki',
    control: 'The search box above the pages',
    inBrain: true,
  },
  {
    id: 'go-graph',
    keys: ['g', 'g'],
    label: 'Go to the graph of this brain’s wiki',
    control: '"Graph" in the side bar',
    inBrain: true,
  },
  {
    id: 'go-decisions',
    keys: ['g', 'd'],
    label: 'Go to the decisions of this brain',
    control: '"Decisions" in the side bar',
    inBrain: true,
  },
  {
    id: 'go-log',
    keys: ['g', 'l'],
    label: 'Go to the log of this brain’s wiki',
    control: '"Log" in the side bar',
    inBrain: true,
  },
  {
    id: 'go-journal',
    keys: ['g', 'j'],
    label: 'Go to the journal of this brain',
    control: '"Journal" in the side bar',
    inBrain: true,
  },
  {
    id: 'go-members',
    keys: ['g', 'm'],
    label: 'Go to the members of this brain',
    control: '"Members" in the side bar',
    inBrain: true,
  },
  {
    id: 'go-proposals',
    keys: ['g', 'r'],
    label: 'Go to the proposals to review in this brain',
    control: '"To review" in the side bar',
    inBrain: true,
  },
  {
    id: 'go-queue',
    keys: ['g', 'q'],
    label: 'Go to what waits for you in all your brains',
    control: '"To review in all" in the side bar, when it waits in more than one',
    curates: true,
  },
  {
    id: 'next',
    keys: ['n'],
    label: 'Go to the next proposal, when you opened this one from what waits in all your brains',
    control: 'The link to the next one, on the proposal',
    inBrain: true,
  },
  {
    id: 'approve',
    keys: ['a'],
    label: 'Go to «Approve all» of the proposal you are reading; Enter approves (curators)',
    control: 'The "Approve all" button of the proposal',
    inBrain: true,
  },
  {
    id: 'parts',
    keys: ['j', 'k'],
    label: 'Next and previous: a change of the list, or a part of the one you are reading',
    control: 'The list, or the index of parts',
    inBrain: true,
  },
  {
    id: 'seen',
    keys: ['v'],
    label: 'Mark as seen the part you are on',
    control: 'The "Seen" box of the part',
    inBrain: true,
  },
  {
    id: 'decide',
    keys: ['d'],
    label: 'Go to the decision of the change you are reading; Enter takes it (curators)',
    control: 'The buttons at the foot of the change',
    inBrain: true,
  },
  {
    id: 'return',
    keys: ['r'],
    label: 'Return the proposal you are reading, with your comment (curators)',
    control: 'The "Return" button of the proposal',
    inBrain: true,
  },
  {
    id: 'edit',
    keys: ['e'],
    label: 'Edit the wiki page you are reading (curators)',
    control: '"Edit" above the page',
    inBrain: true,
  },
]

export type KeyLike = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; typing: boolean }

const SEQUENCE_MS = 1500
const GO: Record<string, Shortcut['id']> = {
  h: 'go-home',
  o: 'go-overview',
  w: 'go-wiki',
  g: 'go-graph',
  d: 'go-decisions',
  l: 'go-log',
  j: 'go-journal',
  m: 'go-members',
  p: 'go-people',
  r: 'go-proposals',
  q: 'go-queue',
}

export function createKeymap(now: () => number) {
  let leader: number | null = null
  return {
    handle(e: KeyLike): Shortcut['id'] | null {
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key
      if ((e.metaKey || e.ctrlKey) && !e.altKey && k === 'k') {
        leader = null
        return 'search'
      }
      if (e.typing || e.metaKey || e.ctrlKey || e.altKey) {
        leader = null
        return null
      }
      if (leader !== null && now() - leader <= SEQUENCE_MS && GO[k]) {
        leader = null
        return GO[k] ?? null
      }
      leader = k === 'g' ? now() : null
      if (e.key === '?') return 'help'
      if (e.key === '/') return 'find'
      if (k === 'e' && e.key === 'e') return 'edit'
      if (k === 'a' && e.key === 'a') return 'approve'
      if (k === 'r' && e.key === 'r') return 'return'
      if (k === 'n' && e.key === 'n') return 'next'
      return null
    },
  }
}
