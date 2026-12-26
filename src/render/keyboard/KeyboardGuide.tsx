import { useMemo, useRef } from 'preact/hooks'
import { DEFAULT_SETTINGS } from '../../core/model/settings'
import { describeGuide } from './describe'
import { KeyBars, KeyLabels, RollArrow } from './Highlights'
import { KeyLayer, Landmarks } from './Keys'
import { placeGuideLabels } from './labels'
import { followKeys, NEAR_WHITES, PIANO_WHITES, type KeyWindow } from './keyWindow'
import { buildLayout } from './layout'
import { Locator } from './Locator'
import { LOCATOR_INSET, PIANO, boardHeight, keysHeight, keysTop } from './metrics'
import type { KeyboardGuideProps } from './types'
import { useElementWidth } from './useElementWidth'
import styles from './KeyboardGuide.module.css'

const FALLBACK_WIDTH = 640

/**
 * Spec "Keyboard rescue", redrawn per DECISIONS U15: the whole 88-key piano, top-down, in one
 * SVG. Each highlighted key — a target, a played target, a key the app is sounding (Listen, the
 * accompaniment), a held key, a wrong key — gets a translucent bar in its part's color and its
 * note name above it (naming settings apply; dense chords stack into lanes). There is no hand
 * letter. A marked roll shows as an arrow above the keys. With `labels` false (a phone-size
 * screen, DECISIONS U75) there are no names and no room reserved for them: the keys and their
 * bars alone, under the roll arrow's strip.
 *
 * With `windowed` (a phone, DECISIONS U228) the whole piano is still drawn, at the size that puts about
 * three octaves in the panel, and slides behind it to the keys to play (`followKeys`): a transform,
 * so the plain keys stay as they are. The keys' height is the same at every width of the window.
 *
 * Cheap to update on the iPad: the plain keys and landmarks are built once per width and passed
 * as the same elements on every update (Preact skips them), so an update only diffs the few
 * highlighted keys. The caller updates `keys` at most once per animation frame.
 *
 * Hiding fades the whole guide over `fadeMs` (spec "Apply the same opacity transition when
 * hiding the keyboard guide"); keep it mounted until the fade has finished.
 */
export function KeyboardGuide(props: KeyboardGuideProps) {
  const {
    keys,
    rollDirection,
    visible = true,
    fadeMs = DEFAULT_SETTINGS.hints.fadeMs,
    naming = DEFAULT_SETTINGS.naming,
    labels: showLabels = true,
    windowed = false,
  } = props

  const measureRef = useRef<HTMLDivElement>(null)
  const width = Math.max(1, useElementWidth(measureRef, FALLBACK_WIDTH))
  const followed = useRef<KeyWindow | null>(null)
  followed.current = windowed ? followKeys(followed.current, keys) : null
  const view = followed.current
  const boardWidth = view ? (width * PIANO_WHITES) / view.count : width
  const layout = useMemo(() => buildLayout(PIANO, boardWidth), [boardWidth])
  const sizing = view ? width / NEAR_WHITES : layout.whiteWidth
  const height = keysHeight(sizing)
  const top = keysTop(showLabels)
  const whites = useMemo(
    () => <KeyLayer layout={layout} height={height} top={top} black={false} />,
    [layout, height, top],
  )
  const blacks = useMemo(() => <KeyLayer layout={layout} height={height} top={top} black />, [layout, height, top])
  const landmarks = useMemo(
    () => <Landmarks layout={layout} height={height} top={top} naming={naming} />,
    [layout, height, top, naming],
  )
  const labels = useMemo(() => (showLabels ? placeGuideLabels(keys, layout) : []), [keys, layout, showLabels])
  const label = useMemo(() => describeGuide(keys, rollDirection), [keys, rollDirection])
  const rollXs = useMemo(
    () => keys.filter((k) => k.state === 'target' || k.state === 'accepted').map((k) => layout.centerX(k.midi)),
    [keys, layout],
  )
  const board = boardHeight(sizing, showLabels)
  const fade = `opacity ${fadeMs}ms ease`

  return (
    <div
      class={[styles.root, props.class].filter(Boolean).join(' ')}
      role="img"
      aria-label={label}
      aria-hidden={visible ? undefined : 'true'}
      data-part="keyboard-guide"
      data-visible={visible ? 'true' : 'false'}
      data-labels={showLabels ? 'true' : 'false'}
      style={{
        opacity: visible ? '1' : '0',
        visibility: visible ? 'visible' : 'hidden',
        transition: visible ? fade : `${fade}, visibility 0s linear ${fadeMs}ms`,
      }}
    >
      {view ? <Locator keys={keys} view={view} width={Math.max(1, width - 2 * LOCATOR_INSET)} /> : null}
      <div ref={measureRef} class={styles.measure} data-windowed={view ? 'true' : undefined}>
        <svg
          // A wider window is a new drawing, in place at once: only a move glides.
          key={view?.count}
          class={styles.board}
          data-part="board"
          width={boardWidth}
          height={board}
          viewBox={`0 0 ${boardWidth} ${board}`}
          style={view ? { transform: `translateX(${-view.start * layout.whiteWidth}px)` } : undefined}
          aria-hidden="true"
          focusable="false"
        >
          {whites}
          <KeyBars layout={layout} keys={keys} height={height} top={top} black={false} />
          {blacks}
          <KeyBars layout={layout} keys={keys} height={height} top={top} black />
          {landmarks}
          {rollDirection ? <RollArrow xs={rollXs} direction={rollDirection} top={top} /> : null}
          {showLabels ? <KeyLabels labels={labels} /> : null}
        </svg>
      </div>
    </div>
  )
}
