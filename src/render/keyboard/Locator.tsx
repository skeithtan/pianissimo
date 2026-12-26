import { useMemo } from 'preact/hooks'
import { KeyLayer } from './Keys'
import type { KeyWindow } from './keyWindow'
import { buildLayout } from './layout'
import { BLACK_KEY_RATIO, LOCATOR_HEIGHT, PIANO, handAttr } from './metrics'
import type { GuideKey } from './types'
import styles from './KeyboardGuide.module.css'

/**
 * The whole piano, very small, over the window (spec "Keyboard rescue"): which octaves are in view, and
 * every highlighted key, also those beyond them.
 */
export function Locator({ keys, view, width }: { keys: readonly GuideKey[]; view: KeyWindow; width: number }) {
  const layout = useMemo(() => buildLayout(PIANO, width), [width])
  const plain = useMemo(
    () => (
      <g class={styles.locatorKeys}>
        <rect class={styles.white} x={0} y={0} width={width} height={LOCATOR_HEIGHT} rx={2} />
        <KeyLayer layout={layout} height={LOCATOR_HEIGHT} top={0} black part="locator-keys" />
      </g>
    ),
    [layout, width],
  )
  return (
    <svg
      class={styles.locator}
      data-part="locator"
      width={width}
      height={LOCATOR_HEIGHT}
      viewBox={`0 0 ${width} ${LOCATOR_HEIGHT}`}
      aria-hidden="true"
      focusable="false"
    >
      {plain}
      {keys.map((key) => {
        const g = layout.keyAt(key.midi)
        return g ? (
          <rect
            key={key.midi}
            class={styles.locatorMark}
            data-part="locator-mark"
            data-midi={key.midi}
            data-state={key.state}
            data-hand={handAttr(key.hand)}
            x={g.x}
            y={0}
            width={g.width}
            height={g.black ? Math.round(LOCATOR_HEIGHT * BLACK_KEY_RATIO) : LOCATOR_HEIGHT}
          />
        ) : null
      })}
      <rect
        key={view.count}
        class={styles.locatorView}
        data-part="locator-view"
        x={0}
        y={-1}
        width={view.count * layout.whiteWidth}
        height={LOCATOR_HEIGHT + 2}
        rx={3}
        style={{ transform: `translateX(${view.start * layout.whiteWidth}px)` }}
      />
    </svg>
  )
}
