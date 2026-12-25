import { msg } from '../../i18n/messages'
/**
 * A search that finds nothing (DECISIONS U220): a phrase drawn like the rows' own (U157), in their five
 * colors, with its top note missing. Where to find the piece, and the way back to the list.
 */
import { Button } from '../../ui/controls'
import styles from './NoMatch.module.css'

/** The right hand, one step apart, up to the missing note and down again. */
const STEP = 30
const RIGHT = [66, 54, 58, 44, 34, 38, null, 38, 34, 46, 40, 56, 66] as const
const LEFT = [
  { x: 5, width: 84, y: 98 },
  { x: 95, width: 84, y: 110 },
  { x: 215, width: 84, y: 98 },
  { x: 305, width: 84, y: 110 },
] as const
const COLORS = ['moss', 'sand', 'clay', 'fern', 'wheat'] as const
const colorAt = (x: number) => COLORS[Math.min(COLORS.length - 1, Math.floor((x / 394) * COLORS.length))]

function MissingNote() {
  return (
    <svg class={styles.drawing} viewBox="0 0 394 126" aria-hidden="true">
      {LEFT.map(({ x, width, y }) => (
        <rect
          key={x}
          class={styles.left}
          data-tile={colorAt(x + width / 2)}
          style={{ '--at': x / STEP }}
          x={x}
          y={y}
          width={width}
          height="10"
          rx="5"
        />
      ))}
      {RIGHT.map((y, i) =>
        y === null ? (
          <rect key={i} class={styles.missing} x={i * STEP + 5} y="13" width="24" height="10" rx="5" pathLength={20} />
        ) : (
          <rect
            key={i}
            class={styles.right}
            data-tile={colorAt(i * STEP + 17)}
            style={{ '--at': i }}
            x={i * STEP + 5}
            y={y}
            width="24"
            height="10"
            rx="5"
          />
        ),
      )}
    </svg>
  )
}

export function NoMatch({
  query,
  onFind,
  onClear,
}: {
  query: string
  onFind: () => void
  /** `byKey`: a key pressed it, so the focus has to go on somewhere. */
  onClear: (byKey: boolean) => void
}) {
  return (
    <section class={styles.noMatch} data-moves="" data-testid="no-match" aria-labelledby="library-no-match">
      <MissingNote />
      <h2 id="library-no-match">{msg('No pieces match “{0}”.', query)}</h2>
      <p>{msg('Search looks at titles and composers.')}</p>
      <div class={styles.actions}>
        <Button variant="primary" icon="music" onClick={onFind}>
          {msg('Find scores')}
        </Button>
        <Button onClick={(e) => onClear(e.detail === 0)}>{msg('Clear search')}</Button>
      </div>
    </section>
  )
}
