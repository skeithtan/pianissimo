import { msg } from '../../i18n/messages'
/**
 * Library and Import (spec "Main user journey" 1–2, "MusicXML score import", "Storage and
 * recovery"). The first screen, bundled with the shell:
 * it imports neither the notation engine nor the piano samples (spec "Deferred assets"); the
 * importer runs in its worker. Backup and restore live in Settings (`views/settings/BackupSection`).
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { INITIAL_PIECES } from '../../app/initialPieces'
import { openPractice, settingsOpen } from '../../app/navigation'
import { pushNotice } from '../../app/state'
import { Button, Notice } from '../../ui/controls'
import { useMediaQuery } from '../shared/usePhone'
import { BrowserNotices } from './BrowserNotices'
import { ConnectPianoCard } from './ConnectPianoCard'
import { LibraryDepsContext, defaultLibraryDeps, useLibraryDeps, type LibraryDeps } from './deps'
import { FileButton, SCORE_ACCEPT } from './FileButton'
import { FindScoresSheet } from './FindScoresSheet'
import { ImportFlow } from './importFlow'
import { ImportSheet } from './ImportSheet'
import { LibraryModel } from './libraryModel'
import { LibrarySkeleton } from './LibrarySkeleton'
import { NoMatch } from './NoMatch'
import { LibraryOpenings } from './openings'
import { PieceCard } from './PieceCard'
import { continuingPiece, started } from './continuation'
import { matchesSearch, searchWords } from './search'
import { SearchField } from './SearchField'
import { useSearchMotion } from './searchMotion'
import styles from './LibraryPage.module.css'

/** Rows with room for a small drawing only (the same width as PieceCard.module.css). */
const NARROW_QUERY = '(max-width: 640px)'

/** The search field shows with more pieces than this (L13). */
const SEARCH_ABOVE = 6

/** The registered view (no props). */
export function LibraryView() {
  return <Library />
}

/** The Library with injectable dependencies (tests). */
export function Library({ deps = defaultLibraryDeps }: { deps?: LibraryDeps }) {
  return (
    <LibraryDepsContext.Provider value={deps}>
      <LibraryPage />
    </LibraryDepsContext.Provider>
  )
}

function LibraryPage() {
  const deps = useLibraryDeps()
  const model = useMemo(() => new LibraryModel(deps), [deps])
  const openings = useMemo(() => new LibraryOpenings(deps), [deps])
  const narrow = useMediaQuery(NARROW_QUERY)
  const [flow, setFlow] = useState<ImportFlow | null>(null)
  const [query, setQuery] = useState('')
  const [finding, setFinding] = useState(false)
  const page = useRef<HTMLDivElement>(null)
  const leaving = useRef<HTMLDivElement>(null)
  const beforeSearch = useSearchMotion(page, leaving, query)
  const search = (next: string) => {
    beforeSearch()
    setQuery(next)
  }

  // A restore in Settings (Backup) can add pieces: the list refreshes whenever Settings close.
  const settingsShown = settingsOpen.value
  useEffect(() => {
    if (settingsShown) return
    void model.refresh()
  }, [model, settingsShown])

  // Release the import worker if the view goes away mid-import.
  useEffect(() => () => flow?.close(), [flow])

  const state = model.state.value
  const pieces = state.status === 'ready' ? state.pieces : []
  // The rows' drawings fill in behind the list.
  useEffect(() => {
    void openings.fill(pieces)
    return () => openings.stop()
  }, [openings, state])
  const tiles = openings.tilesOf(pieces)
  const continuing = continuingPiece(pieces)
  // While it opens, the header is what it is about to be: nothing in it jumps, and a search can begin.
  const loading = state.status === 'loading'
  const expected = loading ? openings.known || INITIAL_PIECES.length : pieces.length
  const searchable = expected > SEARCH_ABOVE
  const words = searchable ? searchWords(query) : []
  const searching = words.length > 0
  const found = searching && !loading ? new Set(pieces.filter((piece) => matchesSearch(piece, words))) : null
  const ordered =
    continuing && !searching ? [continuing, ...pieces.filter((piece) => piece.id !== continuing.id)] : pieces

  // Two groups, named only when the Library has both (U188).
  const groups = [
    { id: 'started', title: msg('In progress'), pieces: ordered.filter(started) },
    { id: 'new', title: msg('Not started'), pieces: ordered.filter((piece) => !started(piece)) },
  ].filter((group) => group.pieces.length > 0)
  const grouped = groups.length > 1

  const startImport = (file: File) => {
    flow?.close()
    const next = new ImportFlow(deps, (piece) => {
      pushNotice({ kind: 'success', text: msg('“{0}” is in your library.', piece.title) })
      // Adding a score opens it: its row says "Opened", like every other way of opening it.
      void model.markOpened(piece.id, piece.createdAt + 1).then(() => {
        void model.refresh()
        openPractice({ pieceId: piece.id })
      })
    })
    setFlow(next)
    void next.openFile(file)
  }

  const closeFlow = () => {
    setFlow((current) => {
      current?.close()
      return null
    })
  }

  const accept = deps.isAppleMobile() ? undefined : SCORE_ACCEPT
  const unavailable = state.status === 'unavailable'

  return (
    <div class={styles.page} ref={page}>
      <div class={styles.leaving} ref={leaving} aria-hidden="true" />
      <header class={styles.header}>
        <h1>{msg('Library')}</h1>
        {searchable ? <SearchField query={query} onQuery={search} /> : null}
        <div class={styles.libraryActions}>
          {expected > 0 ? (
            <>
              <Button icon="music" onClick={() => setFinding(true)}>
                {msg('Find scores')}
              </Button>
              <FileButton
                variant="secondary"
                icon="plus"
                accept={accept}
                disabled={unavailable}
                onFile={(f) => startImport(f)}
              >
                {msg('Add score')}
              </FileButton>
            </>
          ) : null}
        </div>
      </header>

      {/* A search is about the pieces: the way to a piano folds away until it ends (U220). */}
      <BrowserNotices folded={searching} />
      <ConnectPianoCard folded={searching} />

      {loading ? <p class="visually-hidden">{msg('Opening your library…')}</p> : null}
      <LibrarySkeleton show={loading} pieces={expected} />
      {state.status === 'unavailable' ? <Notice tone="warning">{msg(state.message)}</Notice> : null}

      {!loading && pieces.length === 0 ? (
        <EmptyState
          accept={accept}
          disabled={unavailable}
          onFile={(f) => startImport(f)}
          onFind={() => setFinding(true)}
        />
      ) : null}

      <p class="visually-hidden" role="status" data-testid="search-status">
        {found ? msg(found.size === 1 ? '{0} piece found.' : '{0} pieces found.', found.size) : ''}
      </p>
      {found?.size === 0 ? (
        <NoMatch
          query={query.trim()}
          onFind={() => setFinding(true)}
          onClear={(byKey) => {
            search('')
            if (byKey) page.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus()
          }}
        />
      ) : null}

      {groups.map((group) => (
        <section
          key={group.id}
          class={styles.group}
          hidden={found !== null && !group.pieces.some((piece) => found.has(piece))}
        >
          {grouped ? (
            <h2 class={styles.groupTitle} id={`library-${group.id}`} data-moves="">
              {group.title}
            </h2>
          ) : null}
          <ul
            class={styles.list}
            data-pieces={group.id}
            {...(grouped ? { 'aria-labelledby': `library-${group.id}` } : { 'aria-label': msg('Pieces') })}
          >
            {group.pieces.map((piece) => (
              <PieceCard
                key={piece.id}
                piece={piece}
                model={model}
                featured={continuing?.id === piece.id}
                tile={tiles.get(piece.id)}
                opening={openings.all.value.get(piece.scoreVersionId)}
                grouped={grouped}
                narrow={narrow}
                searching={searching}
                hidden={found !== null && !found.has(piece)}
              />
            ))}
          </ul>
        </section>
      ))}

      <ImportSheet
        flow={flow}
        pieces={pieces}
        onClose={closeFlow}
        onOpenExisting={(pieceId) => {
          void model.open(pieceId)
        }}
        onFindScores={() => {
          closeFlow()
          setFinding(true)
        }}
      />
      <FindScoresSheet
        open={finding}
        accept={accept}
        disabled={unavailable}
        onClose={() => setFinding(false)}
        onFile={(f) => {
          setFinding(false)
          startImport(f)
        }}
      />
    </div>
  )
}

function EmptyState({
  accept,
  disabled,
  onFile,
  onFind,
}: {
  accept: string | undefined
  disabled: boolean
  onFile: (file: File) => void
  onFind: () => void
}) {
  return (
    <section class={styles.empty} aria-labelledby="library-empty">
      <h2 id="library-empty">{msg('Your library is empty')}</h2>
      <div class={styles.emptyActions}>
        <FileButton variant="primary" icon="plus" accept={accept} disabled={disabled} onFile={onFile}>
          {msg('Add score')}
        </FileButton>
        <Button icon="music" onClick={onFind}>
          {msg('Find scores')}
        </Button>
      </div>
      <p>{msg('Choose a MusicXML file: .musicxml, .mxl, or .xml.')}</p>
      <p>{msg('Moving from another device? Restore a backup from Settings → Data.')}</p>
    </section>
  )
}
