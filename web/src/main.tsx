import { render } from 'preact'
import './styles/shared.css'
import './styles/tokens.css'
import './styles/app.css'
import './styles/mesa.css'
import './styles/cape-fidelity.css'
import './styles/shell.css'
import './styles/decide.css'
import './styles/charts.css'
import './styles/activity.css'
import './styles/home.css'
import './styles/people.css'
import './styles/library.css'
import './styles/health.css'
import { App } from './app.tsx'
import { startMode } from './lib/mode.ts'
import { watchPlace } from './lib/place.ts'
import { startRail } from './lib/rail.ts'

startMode()
startRail()
watchPlace()
// The first screen is drawn in a task of its own, after the code is read: reading it and drawing the screen
// never add up to one long task that blocks the page (spec B6 CA6).
setTimeout(() => render(<App />, document.getElementById('app') as HTMLElement), 0)
