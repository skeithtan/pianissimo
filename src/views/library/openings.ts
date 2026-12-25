/**
 * What the Library's rows look like (DECISIONS U157): the opening of each score, and the quiet ground
 * each piece keeps. The list itself loads no score package, so the openings are kept beside it, in
 * localStorage (this device's); those missing are read from their packages one at a time after the
 * list is on screen, once per score version. The ground is the piece's own, saved in its record (U224);
 * localStorage has a copy, for the pieces whose record has none yet.
 */
import { signal, type Signal } from '@preact/signals'
import type { PieceRecord } from '../../core/storage/records'
import { openingOf, type Opening } from '../../ui/noteDrawing'
import type { LibraryDeps } from './deps'

const CACHE_KEY = 'pianissimo.openings'
const VERSION = 1
/** Before the first missing opening is read, and between two of them: the list comes first. */
const FIRST_MS = 400
const NEXT_MS = 60

type Openings = ReadonlyMap<string, Opening>

/** The quiet grounds of the rows. */
export const TILES = ['moss', 'sand', 'clay', 'fern', 'wheat'] as const
export type Tile = (typeof TILES)[number]

const isNumbers = (v: unknown): v is number[] => Array.isArray(v) && v.every((n) => Number.isFinite(n))
const entries = (v: unknown): [string, unknown][] => (typeof v === 'object' && v !== null ? Object.entries(v) : [])

function read(): { openings: Openings; tiles: Map<string, number> } {
  const openings = new Map<string, Opening>()
  const tiles = new Map<string, number>()
  try {
    const stored = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as {
      v?: unknown
      openings?: unknown
      tiles?: unknown
    } | null
    if (stored?.v !== VERSION) return { openings, tiles }
    for (const [version, item] of entries(stored.openings)) {
      const { bars, notes } = (item ?? {}) as Partial<Opening>
      if (isNumbers(bars) && isNumbers(notes) && notes.length % 4 === 0) openings.set(version, { bars, notes })
    }
    for (const [id, n] of entries(stored.tiles))
      if (Number.isInteger(n) && (n as number) >= 0) tiles.set(id, n as number)
  } catch {
    // Private windows, blocked storage or a damaged entry: the rows start again.
  }
  return { openings, tiles }
}

export class LibraryOpenings {
  readonly all: Signal<Openings>
  /** How many pieces the Library had here last time; none on a first launch. */
  readonly known: number
  #tiles: Map<string, number>
  #deps: Pick<LibraryDeps, 'getStorage'>
  #run = 0

  constructor(deps: Pick<LibraryDeps, 'getStorage'>) {
    const { openings, tiles } = read()
    this.all = signal(openings)
    this.known = tiles.size
    this.#tiles = tiles
    this.#deps = deps
  }

  /** Each piece's own ground. A piece new to the list gets the one the fewest have, in turn (U224). */
  tilesOf(pieces: readonly PieceRecord[]): ReadonlyMap<string, Tile> {
    const used = TILES.map(() => 0)
    const take = (id: string, tile: number): void => {
      this.#tiles.set(id, tile)
      used[tile % TILES.length]!++
    }
    const unseen: string[] = []
    for (const { id, tile = this.#tiles.get(id) } of pieces) {
      if (tile === undefined) unseen.push(id)
      else take(id, tile)
    }
    for (const id of unseen) take(id, used.indexOf(Math.min(...used)))
    return new Map(pieces.map(({ id }) => [id, TILES[this.#tiles.get(id)! % TILES.length]!]))
  }

  /** Saves the ground in the records that have none: from here on it goes wherever the piece does. */
  async #saveTiles(pieces: readonly PieceRecord[]): Promise<void> {
    const storage = await this.#deps.getStorage()
    for (const { id } of pieces) {
      const tile = this.#tiles.get(id)
      if (tile !== undefined) await storage.updatePiece(id, { tile })
    }
  }

  /** Keeps what these pieces need; scores and pieces that left the Library leave with it. */
  #keep(pieces: readonly PieceRecord[]): void {
    const versions = new Set(pieces.map((p) => p.scoreVersionId))
    const ids = new Set(pieces.map((p) => p.id))
    try {
      localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({
          v: VERSION,
          openings: Object.fromEntries([...this.all.peek()].filter(([v]) => versions.has(v))),
          tiles: Object.fromEntries([...this.#tiles].filter(([id]) => ids.has(id))),
        }),
      )
    } catch {
      // Full or blocked: read again next time.
    }
  }

  /** Saves and reads what is missing for these pieces; a later call (or `stop`) ends the one before. */
  async fill(pieces: readonly PieceRecord[]): Promise<void> {
    const run = ++this.#run
    const versions = new Set(pieces.map((p) => p.scoreVersionId))
    const missing = [...versions].filter((v) => !this.all.peek().has(v))
    if (pieces.length > 0) this.#keep(pieces)
    let wait = FIRST_MS
    const unsaved = pieces.filter((p) => p.tile === undefined)
    if (unsaved.length > 0) {
      await new Promise((resolve) => setTimeout(resolve, wait))
      wait = NEXT_MS
      if (run !== this.#run) return
      // Not saved, the copy in localStorage is tried again next time.
      await this.#saveTiles(unsaved).catch(() => undefined)
      if (run !== this.#run) return
    }
    for (const version of missing) {
      await new Promise((resolve) => setTimeout(resolve, wait))
      wait = NEXT_MS
      if (run !== this.#run) return
      try {
        const pkg = await (await this.#deps.getStorage()).getPackage(version)
        if (run !== this.#run) return
        const opening = pkg ? openingOf(pkg.model) : { bars: [], notes: [] }
        this.all.value = new Map([...this.all.peek(), [version, opening]])
        this.#keep(pieces)
      } catch {
        return // Storage went away: the rows stay as they are.
      }
    }
  }

  stop(): void {
    this.#run++
  }
}
