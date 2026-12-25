/**
 * The Library while it opens (DECISIONS U221): rows on the grounds the first pieces get, with bars for their
 * words and light running through them, as on the staves of a score being prepared (U62). It takes no room of
 * its own, so the list arrives under it and it fades off. A Library that opens at once never shows it.
 */
import { useEffect, useState } from 'preact/hooks'
import { useFadePresence } from '../../ui/fade'
import { TILES } from './openings'
import styles from './LibrarySkeleton.module.css'
import pageStyles from './LibraryPage.module.css'
import cardStyles from './PieceCard.module.css'

/** Most launches are over before this. */
const SHOW_AFTER_MS = 120
const FADE_MS = 240
/** Title and composer of each row, in their own ems: as uneven as real ones. */
const WORDS = [
  [6, 9],
  [5, 9],
  [14, 11],
  [12.5, 7.5],
  [15, 7],
  [11.5, 10],
  [13, 8],
  [9, 10.5],
] as const

export function LibrarySkeleton({ show, pieces }: { show: boolean; pieces: number }) {
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (!show) return setWaited(false)
    const timer = setTimeout(() => setWaited(true), SHOW_AFTER_MS)
    return () => clearTimeout(timer)
  }, [show])
  const presence = useFadePresence(show && waited, FADE_MS)
  if (!presence.mounted) return null
  return (
    <div class={styles.slot} aria-hidden="true" data-testid="library-skeleton">
      <div class={`${pageStyles.list} ${styles.rows}`} style={presence.style}>
        {WORDS.slice(0, pieces).map(([title, composer], i) => (
          <div key={i} class={cardStyles.card} data-tile={TILES[i % TILES.length]} style={{ '--row': i }}>
            <div class={`${cardStyles.main} ${styles.main}`}>
              <div class={cardStyles.text}>
                <p class={cardStyles.title}>
                  <span class={styles.title} style={{ width: `${title}em` }} />
                </p>
                <p class={cardStyles.composer}>
                  <span class={styles.composer} style={{ width: `${composer}em` }} />
                </p>
              </div>
            </div>
            <div class={styles.light} />
          </div>
        ))}
      </div>
    </div>
  )
}
