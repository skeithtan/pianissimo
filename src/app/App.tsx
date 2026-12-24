import { msg } from '../i18n/messages'
/**
 * App shell: renders the current view from the registry (`views.ts`), the compact app bar for
 * non-practice views, the toast area and the Settings overlay, which sits on top of the mounted
 * view, so the selected score and passage are never lost. The URL follows all of this (`router.ts`).
 */
import { useEffect, useRef } from 'preact/hooks'
import { TopEdge } from '../ui/TopEdge'
import { SettingsOverlay } from '../views/settings/SettingsOverlay'
import { AppBar } from './AppBar'
import { getFeatures, type FeatureReport } from './features'
import { LazyView } from './LazyView'
import { currentView } from './navigation'
import { NoticeArea } from './NoticeArea'
import { views } from './views'
import { wakeLock } from './wakeLock'
import styles from './App.module.css'

export function App({ features = getFeatures() }: { features?: FeatureReport }) {
  const view = currentView.value
  const entry = views[view]
  const title = msg(entry.title)
  const main = useRef<HTMLElement>(null)
  const shell = useRef<HTMLDivElement>(null)
  const first = useRef(true)

  // The app bar is part of the page until something is under it (U210).
  const markScrolled = (): void => {
    shell.current?.toggleAttribute('data-scrolled', (main.current?.scrollTop ?? 0) > 0)
  }
  useEffect(markScrolled, [view])

  // A piano never touches the screen, so keep it awake while practicing, or while a piece plays
  // on a phone propped on the music stand (Listen, U72).
  useEffect(() => {
    if (view !== 'practice') return
    const owner = `view:${view}`
    wakeLock.hold(owner)
    return () => wakeLock.drop(owner)
  }, [view])

  // The tab title (and the browser's Back-button history list) names the page.
  useEffect(() => {
    document.title = view === 'library' ? 'Pianissimo' : `${title} · Pianissimo`
  }, [view, title])

  // After navigating, move focus to the new view so keyboard and screen-reader users start there.
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    main.current?.focus({ preventScroll: true })
  }, [view])

  return (
    <div ref={shell} class={styles.shell}>
      {entry.chrome === 'bar' ? <AppBar /> : null}
      <main
        ref={main}
        onScroll={markScrolled}
        class={styles.main}
        data-chrome={entry.chrome}
        data-view={view}
        tabIndex={-1}
        aria-label={title}
      >
        <LazyView name={view} />
      </main>
      <NoticeArea />
      <SettingsOverlay features={features} />
      <TopEdge ground={entry.chrome === 'bar' ? 'var(--bg)' : 'var(--practice-surface)'} />
    </div>
  )
}
