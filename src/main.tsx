import { options, render } from 'preact'
import { App } from './app/App'
import { startShell } from './app/boot'
import { languageReady } from './app/language'
import { settingsOpen } from './app/navigation'
import { startPwa } from './app/pwa'
import { settingsReady } from './app/state'
import './ui/global.css'

// Effects run right after the update that caused them, as React's do after a tap. Preact otherwise waits for the
// next frame, and a sheet, whose fade starts in one effect and whose dialog opens in the next, waited for two.
options.requestAnimationFrame = queueMicrotask

/**
 * The longest the first render waits for a returning player's language (normally precached) and, when the
 * page starts with Settings open, for what is set (about 40 ms).
 */
const FIRST_RENDER_WAIT_MS = 300

function start(): void {
  startShell()
  const show = () => render(<App />, document.getElementById('app')!)
  const language = languageReady(FIRST_RENDER_WAIT_MS)
  const stored = settingsOpen.peek() ? settingsReady(FIRST_RENDER_WAIT_MS) : null
  if (language || stored) void Promise.all([language, stored]).then(show)
  else show()
  startPwa()
}

if (import.meta.env.DEV) {
  // Development only: the Preact DevTools extension needs `preact/debug` loaded before the first
  // render (it also adds dev warnings). `import.meta.env.DEV` is a build-time constant, so this
  // branch and the import are removed from the production bundle (`npm run size` shows no change).
  import('preact/debug').then(start, start)
} else {
  start()
}
