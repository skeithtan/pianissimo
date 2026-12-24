# render/ — notation renderer (WP6)

OSMD 2.2.1 behind a `RendererAdapter`, a serializable `PreparedLayout`, and a framework-free
`StripView` for the practice strip. `keyboard/` (keyboard guide) is a separate package.

## Public API (`src/render/index.ts`)

- `new OsmdRenderer().prepare(input: RenderInput, opts: PrepareOptions): Promise<PreparedLayout>`
  — loads OSMD with a dynamic `import()` (library view never fetches it), engraves `renderXml` as
  one horizontal staffline in a hidden attached container, maps graphics to
  `PerformedNote.index`, reserves label boxes, partitions into segments, discards the SVG tree and
  the OSMD instance. Progress via `onProgress(stage, f)`; `signal` cancels at the next stage
  boundary (every await is followed by a check; a boundary is `stageBoundary()`, which lets pending
  input, a frame and timers run first; a single OSMD call cannot be interrupted), and a
  canceled run rejects with an `AbortError` and returns nothing to cache.
  After it returns or throws nothing of the engraving stays reachable: `discardOsmd` clears the
  instance, empties OSMD's `NoteToGraphicalNoteMap` and unsets the calculator statics that would
  keep the last `EngravingRules` (and through them the engraved SVG tree) alive once no other
  engraving is in flight (`tests/e2e/render-lifecycle.spec.ts`).
  `RenderInput` = `ScorePackage.renderXml` + `ScoreModel` fields (the model satisfies it).
- `prepareLayout(adapter, cache | null, input, opts)` — cache hit or prepare + put.
- `LayoutCache` (`get(key)`, `put(layout)`), `MemoryLayoutCache` (byte-bounded LRU),
  `storeLayoutCache(store)` adapting the storage module's `getLayout/putLayout`, `layoutKey(...)`
  (score version + renderer version + label chars/font (+ `|hints` for the tight room) + segment
  width; zoom is not in the key),
  `isPreparedLayout(v, key)` (format/key check + allow-list scan of all markup).
- `new StripView(host, layout, opts)`:
  `setCursor(posWholeNotes, {smooth})`, `wrapTo(posWholeNotes)` (loop wrap: a quick 320 ms
  ease-out pan back to the loop start; past 2.5 viewports it lands 1.5 viewports short of the
  target without a transition, then pans the rest), `setTargets(notes)`, `setAccepted(notes)`,
  `setCountIn({start, span, progress, beats, remaining}|null)` (Keep time's count-in, once per frame:
  the cursor, at full strength, runs up to `start` along its line at the music's pace from `span`
  whole notes before it, on the strip past the first bar over empty paper, on the page from its
  system's left edge at most, easing in from where it was; everything but the first bar (from the
  start to its barline or the loop's end, at least `SPOT_MIN_WIDTH`) fades toward the paper under
  the cursor (`CountInSpot`); the loop's handles and ✕ hide (`pn-counting`); dots in a bubble in
  the cue row fly in from the middle of the score, already moving as they fade in, and count the
  clicks left, tail and last dot over the first note, one going per click; `shared/countIn.ts`;
  null ends it, restores the cursor `setCursor` last asked for and lifts the dimming),
  `setTimingCue('rushing'|'dragging'|null, enabled)`
  (a glass pill fixed just above the active staff that follows the playhead horizontally,
  with left chevrons on blue or right chevrons on copper and a matching playhead tint, U196;
  `shared/timingCue.ts` writes the direction on the pill and the cursor bar only, so a change never
  restyles the score; the pill is placed from the playhead's last place in the same call, and only
  `transform` / `translate` / `opacity` animate), `setOttavaEmphasis(spans)`,
  `setLabels(Map<note, text>)`, `setLabelOpacity(Map<note, 0..1>)` (every frame OK),
  `setLoop({fromOcc,toOcc,start?,end?}|null)` (a `PassageRange`; exact edges draw a note-level band),
  `setSnapPositions(onsets)` (the hands' exact onsets: loop edges and the dragged playhead snap to
  them), `setCursorDraggable(bool)`, `setNoteTaps(bool)`, `setLoopEditable(bool)`, `setLoopSelectMode('off'|'tap')`,
  `setCursorAction(visible)` (circular "Repeat from here" button on the cursor bar, fades; inert
  while hidden; no pressed state; it sits dead center in the gap between the staves,
  `shared/cursorAction.ts`), `setCorrections(marks: CorrectionMark[])` (teacher's red-pen
  marks after an attempt, `{ notes, kind, text, repeat? }` with kind `'wrong'|'early'|'late'|
  'accidental'|'octave'|'spread'|'tie'|'pedal'|'missed'|'peek'`, a `'peek'` (Memorize's "Peeked") drawn
  as a dashed rounded box in a quiet ink, not a red ring; `repeat >= 2` draws a double ring and
  ` ×N` label; `[]` clears them), `setReminders(marks: ReminderMark[])` (a highlighter swipe behind
  each place's noteheads, `{ notes, level: 'faint' | 'firm' }`, `shared/reminders.ts`, under the
  engraving, non-interactive; `[]` clears them),
  `setMemoryCover({shownFrom, shownTo} | null)` (Memorize, `shared/memoryCover.ts`: only notation with
  an onset in the window shows; the rest is empty manuscript in the paper's color, staff lines and
  barlines drawn from the layout, in score coordinates above the notation, its marks and the
  corrections and under the loop band; edges by onset column, clear of the previous noteheads and
  wide of the next column's accidentals, a short feather at the far edge; moving an edge writes
  transforms and a clip width in the view's frame; a stretch uncovered fades its cover out over 320 ms
  (one fading piece per reveal, with the marks and soft edge it hid; U175) and a stretch covered again
  fades in over 300 ms; names and bar numbers draw over the cover (`.pn-memory .pn-over`) and names
  fade in;
  accepted notes it hides get a filled notehead mark; no respacing glide while it is on; the page
  covers per system, from after each system's clef and key),
  `setBrowseEnabled(bool)`, `returnToCurrent()`, `isBrowsing()`, `browsedPosition()`, `setZoom(s)`, `zoom()`,
  `occAt(clientX)`, `visibleLabels()`, `stats()`, `flushNow()` (tests), `destroy()`,
  `respaceSnapshot(nextLayout)` / `respaceFrom(snapshot)` / `whenRespaced()` / `holdLabels(on)`
  (respacing glide, below; the page view has the same methods).
  Callbacks: `onBrowse`, `onSeekRequest(occ)` (tap outside select mode; while note taps are on
  only a tap on a bar without a note of the hands),
  `onCursorSeek(position) → boolean|void` (dragged playhead released on a note, or a tapped note
  while `setNoteTaps(true)`; `false` puts it back), `cursorDragLabel(position)` (readout text), `onLoopChange(range|null)`,
  `onLoopSelectModeChange`, `onVisibleLabels(addedNotes)`, `onZoomChange`, `onCursorAction(occ?)`
  (`cursorActionLabel` overrides the accessible name; the button stays with the cursor, so `occ` is
  never passed; browsing ends with the press).
- Pure helpers: `positionToX`, `occAtX`, `occAtPosition`.
- **Page mode (portrait)**: `PrepareOptions.mode: 'page'` + `pageWidth` (layout px the systems
  wrap to; `pageWidthFor(stageWidth, zoom)` = (stage − 2 × 16 px) / zoom, rounded to 8) prepares
  a page layout: `layout.mode = 'page'`, `layout.systems` (`SystemGeometry`: bar range, page y
  extent, staves), `system` on occurrences, notes and segments (`SegmentData.y0/y1`),
  `params.pageWidth`, `contexts` / `contextChanges` empty. Keyed `…|page<width>`; the strip's key
  is unchanged. `new PageView(host, layout, opts: PageOptions)` implements the strip's whole
  public API (the practice session's `StripSink` + the view's `StripHandle`) with page
  semantics, plus `occAt(clientX, clientY?)`, `cursorClientX()`, `currentSystem()`;
  `PageOptions.zoomDebounceMs` (250).

## Design

- **Prepare** (`osmd/adapter.ts`): rules `SheetMaximumWidth` lifted (OSMD otherwise wraps a
  "single" staffline into new systems past 32 767 px — asserted to be one system), multi-rest
  generation off, measure numbers/titles off. **Label room** (`LabelSizing.room`, DECISIONS R3
  revised): `'all'` (default; Labels All / Conditional) spaces at `VoiceSpacingMultiplierVexflow
  1.4` (OSMD 0.85): room for a label beside nearly every notehead in one engraving; if > 0.5 % of
  labels still need a callout, spacing widens for both staves together. The strip normally allows
  two retries. With 500 labels or more, the first takes the larger of measured demand and the two
  minimum 15% increases combined (32.25%). Shorter scores and the last retry have a 15% minimum.
  Each retry can at most double the spacing.
  `'hints'` (Labels Off) engraves once
  at `HINTS_SPACING` 1.0 and lays labels out for one group at a time (below).
- Strip and page views keep the number on each printed tuplet, including consecutive groups.
  Glissandos use a wavy line by default, slides use a straight line, and an explicit wavy or
  solid line in the MusicXML takes precedence.
- **Extraction** (`osmd/extract.ts`): OSMD graphical model → per-notehead `GraphicNote`
  (occ = measure index, staff, voice, onset fraction, sounding MIDI = `halfTone + 12`, grace,
  notehead bbox, staff-entry x); measure x ranges + onset anchors; staff lines; ottava brackets
  (VexFlow draws them as loose `text`/`path` siblings — found from `VexFlowOctaveShift` start/stop
  notes); clef/key/time glyph groups; label obstacles = every SVG leaf except staff lines, long
  curves/beams sampled along their outline. For disconnected strokes, `sampleRanges` uses each
  segment's control points to bound both its position and its distance along the path. Only
  samples that could reach the query need a native lookup. Other SVG commands keep the full scan.
- **Mapping** (`mapping.ts`, pure): strict key (occ, staff, voice, onset, midi, grace), then
  relaxed passes (no voice, no staff, occ+onset+pitch, microtone fractional pitch) counted in
  `report.relaxedMatches`; a unison engraved once is shared (one label unit).
- **Label font** (R14 revised): `LABEL_FONT_FAMILY` = self-hosted "Pianissimo Label" (Inter
  Bold Basic Latin + Noto Music ♯ ♭ ♮ 𝄪 𝄫 by unicode-range, both faces declared at 700 so
  Chromium joins them, `public/fonts`, OFL, 9.9 + 2.9 kB woff2, `@font-face` in strip.css,
  `font-display: block`) → system UI. `loadLabelFont` runs before measuring in `prepare` and when a strip mounts.
- **Label metrics** (`labels/metrics.ts`): the reserved box is the widest label the naming family
  of `maxChars` can produce (every name × ♯ ♭ ♮ 𝄪 𝄫/none × octave digit), measured once per text
  with canvas `measureText` in the label font (700 weight, `LABEL_FONT_PX` 13.5 px by default;
  `ADAPTER_VERSION` pn-9) and cached for
  the session; + 2 px, 1.2 em high. Measure numbers are measured in the `.pn-mnum` font (500,
  11 px). No canvas or a rejected font → the deterministic 0.62 em (labels) / 6.4 px per char
  (numbers) estimate; `PrepareOptions.textMeasurer` injects a measurer (tests).
- **Measure numbers** (`labels/numbers.ts`, pure, R6): each box starts 2 px right of its barline,
  19 px above the top staff line, and moves up in 3 px steps until it clears every engraved mark
  above the staff and the numbers already placed (never down into the staff). Label layout
  takes the boxes as obstacles, so labels never cover numbers either.
- **Labels** (`labels/layout.ts`, pure): the measured worst-case box for every unit, preference
  right → left (small x nudges) → half-height stagger (only if nearer its own head) → stack with
  leader → callout above/below the staff with leader (always succeeds, extends vertical label
  space). Never omitted or shrunk. Each free position has a cost and the cheapest wins; one that would
  mislead (level with another note, nearer a neighbor, over the barline in `LabelUnitInput.bar`, on
  the other staff) pays extra (`faultCost`). A chord whose names do not all sit cleanly is placed as a
  group (R21): split between its sides in pitch order (`chordSides`), or as one stack above or below it
  (`chordStack`). Room `'hints'`: a label avoids marks and its own group's labels only
  (`LabelUnitInput.group` = bar + onset), and its callout or stack searches near the staff, then settles
  over a mark, never over the noteheads it names. `tied` units have no hint and are placed last.
- **Partly named chords** (`labels/partial.ts`, pure, R22): room `'all'` also stores, for chords whose
  names are not all level with their notes, up to six other places per name (`PreparedLayout.partial`),
  free of marks and of other bars' names, never past the height the score has. When some names of a bar
  are hidden, `partialPlaces` gives the shown ones of such chords the cheapest places that keep them
  apart and in pitch order. The views call it for bars whose shown names changed, without engraving.
- **Respacing** (`shared/respace.ts`): Labels Off ↔ on swaps the engraving; the old view's
  `respaceSnapshot(next)` (its layout → screen frame and, when it is the wider engraving, its
  mounted marks with `getBBox` x extents, descending into groups wider than 30 px) goes to the new
  view's `respaceFrom`, which cuts the wider engraving into one slice per onset column (half way
  to its neighbors; bar / line ends to the barlines / line ends), matched to the same onset in the
  other engraving, and glides each slice (an SVG of copies of the marks it overlaps, clipped) from
  its old screen place to its new one: 420 ms, `--ease-standard`, Web Animations transforms, only
  slices on screen at either end. Meanwhile the view's own notation, loop and corrections are
  hidden (`.pn-respacing`). Visible names are cut too (whole, by their center) and fade in the
  overlay (`.pn-respace-in` / `-out`), so the view's own names show at once when it ends. The strip's cursor is fixed,
  so its note stays; the page first scrolls so the cursor's line keeps its screen y. During
  playback, an inner layer follows the live view frame, including the page's visible follow-scroll
  offset, while the outer viewport clip stays fixed (U63). A rapid reversal waits on
  `whenRespaced()` before taking its snapshot, without stopping playback. No glide while
  browsing, dragging, wrapping the strip, or with reduced motion.
  The page cursor follows the same eased progress between the two layouts' current musical
  positions and staff spans (U64). Playback and respacing bypass CSS seek transitions. An
  initial unchanged-size ResizeObserver notification does not reset the page's handoff anchor.
  A resize never downgrades a pending smooth or rewind follow; a height change alone (the cue
  row opening or closing) glides to the new resting place, a width change relayouts at once.
- **Segments** (`partition.ts`): measure-range segments ≥ 400 px (a measure or two, PF6). A
  top-level unit belongs to the segment holding its center and is also copied into every segment
  it reaches more than 1.5 px into, clipped by the segment viewBox (2 px seam overlap), so ties/
  slurs/hairpins/pedal lines cross boundaries intact while a neighboring measure whose barline
  only touches the boundary is not copied. Noteheads tagged `data-n`, glyphs `data-h` (hand),
  ottava parts `data-o`.
- **Sanitization** (`sanitize.ts`): element/attribute allow-list, no `url(`/`javascript:`,
  geometry rounded (0.1 px paths), default attributes dropped, engraver black → `currentColor`.
  `isSafeSvgMarkup` (cached layouts) is a single-pass scanner that accepts only the form
  `outerHTML` gives a sanitized tree: allowed names spelled exactly, one space before each
  attribute, double-quoted values, matching end tags, no comments, CDATA, self-closing tags,
  controls or character references other than `&amp; &lt; &gt; &quot;` (and `&nbsp;` in text).
  `url(`/`javascript:` are checked in attribute values only: text between tags is inert.
- **Cursor path** (`strip/cursorPath.ts`, pure): knots are every onset anchor in global position
  order; a bar's last onset glides straight to the next bar's first onset. Continuous following
  uses monotone cubic interpolation with continuous speed and exact onset alignment. A held
  practice gate therefore leaves the required note exactly beneath the cursor.
- **StripView** (`strip/`): content layer with `translate3d + scale` only; the screen-space cursor
  stays at 1/3 throughout playback, browsing, zoom, and pointer/keyboard seeks. Leading/trailing
  space lets the first/final notes reach that same anchor. The cursor is a plain translucent pill
  that lifts the notes under it to full contrast (`backdrop-filter`; `shared/cursorReach.ts`, U176), of
  fixed height: the staves plus `CURSOR_OVERHANG` at each end,
  stretched to clear every notehead of the piece (`HEAD_CLEARANCE`); staves only in Memorize. Far jumps are unanimated (loop wraps pan, `wrapTo`);
  segments mount for viewport ± 1 viewport (both old and new views during smooth scroll), with bounded
  detached LRU and O(changed notes) frame updates. Labels exist only while opacity > 0.
  Sticky clef/key/meter includes the five lines of each staff with matching theme opacity
  (a layer as wide as the block plus its fade). A stationary viewport mask fades moving notation
  into the signatures without a divider. The pinned block and both masks are never transitioned:
  a glide (seek, wrap, rewind) that pins or releases the opening is drawn frame by frame
  (`glideTx`, the CSS curves in `strip/glide.ts`, no layout reads), so on every frame the block
  sits at max(edge, its engraved x) and the masks match (U125); other glides stay CSS transitions.
  Zoom fits both the staff height and the widest context before the fixed cursor, keeping the
  active notes unobscured on narrow screens. The fit is applied to the requested zoom on every
  mount and resize without `onZoomChange` (a short strip never lowers the saved preference; the
  zoom comes back when there is room); pinch, ctrl-wheel and `setZoom` report. A notehead that
  PF6 copied into a neighboring segment gets the note classes there too, but the halo / ring /
  play mark lives only in the owning segment.
  A mid-bar clef change switches the sticky clef at its engraved change clef (else at its onset),
  not at the barline (`ADAPTER_VERSION` pn-7).
  Browse bounds (U96): `clampTranslate(tx, firstX, contentWidth, viewport, scale, anchor)` keeps the
  fixed cursor line between the piece's first cursor stop `firstX` (the cursor x at position zero,
  fixed at construction; the same x `scrollTranslate` uses at the start) and the content's right edge.
  Drag, wheel, handle-drag edge scroll and zoom while browsing all go through it, so the clefs, key and
  time signature never slide under the line; at the limit the view equals the piece at its start.
  A finger's swipe (U150, `strip/swipe.ts`) is native: `.pn-scroll`, an empty scroller under the music
  (whose layers let touches through), is lined up with the translate when a finger lands (and, on a touch
  device, once the music has been still), then drives `browseTx` (or the review's frame) unclamped until
  it settles (`scrollend`, or `SWIPE_SETTLE_MS` without a scroll event); that is the browse release.
  Nothing writes the scroller meanwhile, and playback never does. Two fingers are canceled for it.
  Desktop Safari's trackpad drives it too (U153, `SwipeScroller.trackpad`): the root's wheel listener is passive
  there, the scroller keeps up with the music (`KEEP_UP_MS`), any scroll it did not write is a swipe, and
  momentum that outlives a return is ignored until the trackpad is quiet.
  A released pinch (U152, `strip/stretch.ts`) coasts or bounces as a display factor (`stretch`) on the
  unchanged zoom: no `--pn-zoom` on the root per frame, only on the cursor and loop controls; `settleZoom`
  sets the zoom where it lands and `flush` reports it once.
  Browsing moves no position (U151): the cursor stays on its note (screen x = the drawn translate plus the
  note's), `browsedPosition()` is null, and `returnToCurrent()` springs music and cursor back to the fixed
  line together (`springBack`, an offset from the live target decayed per frame, never a CSS transition).
  Keyboard seeks start from the cursor's note and end browsing when accepted. A cursor grabbed while
  browsing (`cursorDrag.free`) moves over the still music.
- **Theme**: no colors in cached SVG; `--score-paper/--score-ink/--score-ink-muted`, `--danger`,
  `--color-loop`, `--color-target/accepted`, `--accent`, motion tokens with fallbacks; switching
  `data-theme` / `data-score-paper` recolors instantly without re-engraving.
- **Feedback**: the cursor is blue with Rushing, amber with Dragging, and uses the theme tint
  whenever the cue is absent. The app supplies the optional mistake flash. Ottava emphasis stays available.
- **Notehead color**: purple shows the current learner targets and green shows accepted notes.
  Notes played by the app use normal ink. Listen follows playback with the cursor.
- **Teacher corrections** (`setCorrections`): after an attempt, a hand-drawn red ring (`--danger`,
  2.5 px, a single pen stroke slightly more than once around with growing radius, rotated −3°;
  recurring marks with `repeat >= 2` add a second ring and ` ×N` label)
  around each mark's noteheads — one ring per staff, union box + 10 px — and one text per mark
  (13 px bold label font, red, `pn-corr-halo`: a 3 px `paint-order: stroke` halo in the score
  paper). Every kind uses the same pen; the kind is a class (`pn-corr-<kind>`). Labels never sit
- **Quiet reminders** (`setReminders`, `shared/reminders.ts`): a pink highlighter swipe behind
  the noteheads of each staff of the place, slanted like a chisel tip (`REMINDER_SLANT`, tilted
  `REMINDER_TILT`); `firm` adds a second, stronger pass. Opaque fills (`--pn-reminder` and
  `--pn-reminder-firm` from `--score-reminder` and `--score-reminder-firm`), never the score's ink
  and never a glyph that could read as an engraved marking. The non-interactive layer sits between
  the loop band and the engraving on both `StripView` and `PageView`, fading in/out over 180 ms.
  over notation: a mark whose top ring is on the upper half of the staves puts its label in a band
  above the top staff, otherwise below the bottom staff, centered on its nearest ring with a 1.5 px
  leader (`pn-corr-leader`) to the ring's edge. Row 0 starts beyond the top (bottom) staff line,
  the mark's ring, measure numbers, ottava brackets and note names under the label's width, and
  36 px beyond the nearby noteheads of that staff (stems and beams). Rows are 16 px; left to right,
  a label whose box (canvas-measured, else 0.62 em per character, + 6 px gap) would overlap one
  already placed in its band moves one row farther from the staff, up to three rows, else its text
  and leader are dropped and the ring stays. A chord on both staves shares one label (top band).
  A `'spread'` mark with rings on several staves joins them with a 2.5 px line (`pn-corr-link`)
  along their centers' line, from ring edge to ring edge, drawn under the rings in the same SVG.
  Each mark is one small SVG on `.pn-corrs`
  inside the scaled content (layout px; `shared/corrections.ts`, used by the page too, per system), so it scrolls and zooms with the notation; DOM is built
  once in the next frame after a call (the same marks again are a no-op), nothing per frame, no
  pointer events. Fade in 300 ms staggered 40 ms left to right; replaced or cleared marks fade out
  in 200 ms and are removed on `animationend` (fallback timer 260 ms). Reduced motion: opacity
  only, no stagger.
- **Review after a completed pass** (`setReview`, `setReviewInset`, `strip/review.ts`, U97): on,
  the strip blends (650 ms, ease in-out cubic; back in 420 ms) from the playing frame to a review
  frame: the largest zoom, at most the playing zoom and at least `reviewMinZoom` (default
  `REVIEW_MIN_ZOOM` 0.6, never below `minZoom`), at which the loop's extent fits between the
  sticky signatures (their width + fade, scaled) and the right edge with 24 px margins and the
  staves fit between the top and bottom insets (`setReviewInset(bottom, top)`); centered when it fits, else from the loop start. The strip root is `overflow: clip` (never scrolled itself). `PageView.setReviewInset(bottom, top, header)` is what floats over the page's edges (U193): the music scrolls under it, starts below it and rests in the middle of the rest. `PageView.setReview` only toggles `pn-review` (loop controls hidden, no zoom). Blend: scale
  `s0 → sR`; the cursor's screen x from the anchor to the cursor note's review x; the translate
  keeps the cursor note under the cursor on every frame, so a moving transport needs no
  retargeting. Driven in `flush` per frame (`pn-instant`, `performance.now()`), both ends mounted
  on the first frame, `--pn-zoom` written once landed; `zoom()` and the requested zoom never
  change. While on (`pn-review`): the music holds still, the cursor moves over it (a `wrapTo`
  glides the cursor, no pan), loop controls hide, the grip is inert, a drag pans and a pinch /
  ctrl-wheel zooms the review only (no `onBrowse`, no `onZoomChange`), a gesture lands a running
  zoom, `respaceSnapshot` returns null. A strip told before its first frame, or with reduced
  motion, switches at once. Off without a loop: the playing frame.
- **Loop UI** (U156): rounded tinted band over the passage, slim solid grips (28×72, 24×62 on a phone,
  counter-scaled to stay that size at any zoom, with the old tabs' touch target), solid ✕ in its middle
  (52 px; 44 px when the band is under
  150 px on screen, never hidden while editable) centered; pointer capture, never inverts,
  `setLoopEditable(false)` hides controls. Handles snap to loop knots (`strip/snap.ts`:
  every barline plus every onset of the hands inside a bar; without `setSnapPositions` barlines
  only; a drag ends uncommitted when the loop is replaced, cleared or locked meanwhile, or on
  `pointercancel` / `lostpointercapture`; one drag at a time, following only the pointer that
  started it): a note-level edge is drawn halfway between the edge note and the engraved entry before
  it, a loop keeps at least one note, arrow keys step one note (Shift: one barline), and a drag
  near the strip's edge scrolls the music (then stays there, browsing).
- **Playhead drag**: while `setCursorDraggable(true)`, the ≥ 44 px cursor grip scrubs the music
  beneath the fixed bar. The selection snaps to note onsets, a bar/beat pill shows above the bar,
  and edge dragging continues through the score. Release calls `onCursorSeek`; refusal restores
  the prior note under the bar. One layout read per gesture, then O(log onsets) arithmetic.
- **Tap on a note** (U177): while `setNoteTaps(true)` (nothing plays, Repeat mode included), a tap
  (on the cursor too) calls `onCursorSeek` with
  the tapped bar's onset nearest the tap (`knotInBar`) and the music glides it under the bar like
  any seek (180 ms; the page's cursor glides along its system). A bar without a note of the hands
  is `onSeekRequest(occ)`, as every tap is while playing. The strip resolves a tap where the music
  was at touch-down (`gesture.startTx`): music that plays moves on before the lift.
- **Keyboard playhead** (U25): the grip is a horizontal `role="slider"` (`cursorLabel`), focusable
  exactly while draggable (`inert` otherwise). ← / → seek to the previous / next snap onset,
  Shift+← / → to the first onset of the previous / next bar, Home / End to the ends; each press
  calls `onCursorSeek` and moves the music beneath the fixed cursor unless refused. `aria-valuetext` and the bar/beat pill
  (visible with `:focus-visible`) come from `cursorDragLabel`; they are set on focus and per key,
  never per frame.

## Page mode (`osmd/page.ts`, `page/`)

- **Prepare** (`preparePage`, dispatched from `OsmdRenderer.prepare`): OSMD engraves a normal
  endless page (`renderSingleHorizontalStaffline: false`) in a hidden container `pageWidth` wide,
  page margins 1 / 2.5 OSMD units (room right of a system's last notes for their labels).
  VexFlow measures repeated octave marks once per SVG backend for each text, measurement mode
  and set of attributes except y. WebKit's measured width can depend on x.
  `readPageMeasures` reads noteheads and the bar range of each system. For persistent labels,
  `labels/spacing.ts` checks gaps at shared onset columns. If they force another engraving,
  skip the remaining SVG measurements and placement and record `null` for that pass in
  `stats.labelFailuresPerIteration`. Otherwise `extractPage` reads the staves, ottavas,
  `g.staffline` groups (braces go to the nearest system) and label obstacles. The last pass
  always places bar numbers (R6, opening bars only) and reserves labels against each system's
  marks with `layoutLabels`.
  Up to three passes widen voice spacing so bars wrap. If a bar already alone on a system is
  still crowded, the canvas widens too, preserving full-size notes and labels. Off stays at
  one compact engraving. Cache keys use the requested width; params record the actual width.
- **Restacking** (`page/stack.ts`): OSMD's vertical spacing knows nothing about reserved labels, so
  each system's content extent (marks, labels, number, ottava brackets; + 6 px) is stacked below
  the previous one with `PAGE_SYSTEM_GAP` 36 px, and every coordinate of that system moves by the
  same `dy` into page space. Segments (`partitionPage`): one per system, viewBox in page y, the
  engraving wrapped in one `translate(0 dy)` group (systems share no marks: OSMD draws each tie /
  slur / bracket piece in its own system's staffline).
- **View** (`page/PageView.ts`, `page.css` on top of strip.css: the root is `.pn-strip.pn-page`,
  so every token, note state, label, cursor, loop and correction style is the strip's): a
  scrolling sheet (`overflow: auto`, `overscroll-behavior: contain`, which keeps the sheet's own
  rubber band and only stops scroll chaining; locked while browsing is disabled), content scaled
  by the zoom and centered when it fits, systems
  mounted for the visible range ± one viewport with the strip's bounded LRU
  (`page/segments.ts`: `SegmentStore` by y). The cursor pill (the strip's,
  U176, its height fixed per system; `PageGeometry.cursorSpan` stops it at the middle of the gap to a
  neighboring system's content)
  rides on the sheet at the position's x along its system's `CursorPath` (knots = that
  system's onsets); 180 ms glide per seek, per-frame while following, a jump at a system change.
  The repeat button rides on it. **Follow**: when the system changes, and on a seek / wrap /
  return, the sheet scrolls so that system's staves sit in the middle (U146; the opening systems stay until one is past it; one `scrollTop` write plus
  a 300 ms Web Animations FLIP glide in `--ease-standard`; reduced motion: instant).
  Long jumps animate only the last viewport of travel. The renderer mounts every system
  that can appear in the glide within the normal window around the destination. Wider
  systems also pan horizontally as the cursor approaches the right third, keeping read-ahead
  visible. Both axes are captured in respacing frames. Following stops while browsing (a scroll the view did not write, with browsing enabled →
  `onBrowse(true)`, Return button). A tap, accepted playhead drag, or accepted keyboard seek ends
  browsing. **A learner's scroll is native** (momentum and bounce): from its first touch, wheel
  or mouse press on the scroller until it settles (`scrollend`, else 200 ms without a scroll,
  wheel or touch move and no finger down; a contact whose end never arrives is let go after 1 s),
  the frame writes no `scrollTop` / `scrollLeft` (iOS stops a scroll's momentum and bounce for
  both axes on any script write), no sheet size and no scroller lock; the follow it owed, a
  clamp and a lock asked for meanwhile are done once, when it settles. A tap settles at once;
  Return (and a Start's `returnToCurrent`) ends a scroll still gliding. Handle, playhead and
  image-zoom gestures place the page themselves. The scroller's pointer and touch listeners are
  passive (only the wheel's is not: a ctrl-wheel zooms the score). `browsedPosition()` returns null because scrolling never changes the page cursor's
  musical position. Resuming calls `returnToCurrent()` to restore following. **Loop**: one band per
  system crossed (`PageGeometry.loopBands`), handles at the two edges, ✕ on the first band; a
  either handle can drag vertically onto another system. Reaching the right/left page edge
  wraps to the next/previous system once per edge entry, keeping that system near the held
  finger; holding near viewport edges scrolls to further systems or along a wider system.
  Horizontal wrapping waits until the actual system edge is reached. The selected edge
  still snaps to notes/barlines and cannot cross the other edge. Canceled drags do not commit.
  Arrow keys also step across systems (U59).
  **Playhead drag**: within the current system; keyboard (← → Shift Home End) across systems.
  **Zoom**: pinch / ctrl-wheel / `setZoom` scale the page at once; 250 ms later
  `onZoomChange(scale)` asks the owner to re-prepare at the new page width. A zoom-in scales the
  zoom already asked for (so a trackpad's many small ctrl-wheel steps add up while the narrower
  page is pending), a zoom-out the scale shown (so the page shrinks at once).
  **Width fit** (R17): `PrepareOptions.pageMaxWidth` caps the canvas (a dense bar alone
  on its system that needs more keeps its stacks and callouts, and no engraving is spent on it);
  the key gains `|max<w>`. `PageOptions.fitWidth` shows the page at min(requested zoom,
  (host − 2 × 16) / canvas width) on every path (open, zoom, pinch, ctrl-wheel, a host resize,
  relaid out inside the ResizeObserver callback so no frame shows the old scale, a layout wider
  than asked); the requested zoom is kept, re-fitted on resize and reported as is (a pinch in
  past the fit still asks for a narrower page, and nothing on screen grows until it arrives: a
  scaled preview would cut the system's ends off). Unless magnified (`imageZoom`), the page is
  `pn-page-fit`: the sheet is the scroller's own width (CSS 100%, `overflow-x: clip`), the
  scroller `overflow-x: hidden; touch-action: pan-y`, so it cannot scroll, drag or bounce
  sideways by construction (also with a classic scrollbar, and for the loop handles, playhead
  readout or ottava reminder near the edge; the reminder flips to the cursor's left there), and
  the horizontal follow, pan, mouse drag-to-pan and edge scrolling are inert.
  **Image zoom** (U83, a phone upright): `PageOptions.imageZoom` makes a pinch / ctrl-wheel /
  `setZoom` magnify the page as engraved, 1× (fitted) to `MAX_MAGNIFY` (4×), anchored at the
  fingers (two fingers pan too; iOS pinches come from touch events), with no `onZoomChange`; the
  owner keeps the magnification across re-engravings through `initialMagnify` / `onMagnify`.
- Reference piece at 565 px requested width: three engravings produce an 1180 px canvas,
  with complete mapping. The dense reference bar expands from 530 to 1145 px and its stacked
  or callout labels drop from 23 to 5. Real reference-tablet timing still needs measurement.
- **Shared with the strip**: both views extend `ScoreView` (`shared/ScoreView.ts`), which has the note
  states, labels, corrections, reminders, Memorize's cover, the cursor and loop elements, the loop
  handles' keys and the frame. `StripSegmentStore` and `PageSegmentStore` (`segments.ts` beside each
  view) extend `SegmentStore` (`shared/segments.ts`) and only say how a segment is found, numbered and
  placed. Put a change that suits both views there; the cursor's place, scrolling, zoom and gestures
  are each view's own. A shared field must not be declared again in a view: that resets it.
- Not done: dragging the playhead across systems (keyboard only); the ottava
  reminder is one pill at the cursor (the strip has one per staff); pinch is synthetic-tested only.

## Measurements (this container, x86; Playwright, all-note labels, 1180×400 strip)

The reference piece column was measured on the earlier 59-bar revision (1353 notes); the piece now has 61 bars (1386 notes) and has not been re-measured.

| | Reference piece, earlier 59-bar revision (Chromium / WebKit) | importer `generateLongScore(500)` | renderer `long-500` |
| --- | --- | --- | --- |
| OSMD load (first) | 366 / 204 ms | – | – |
| engrave (all iterations) | 810 / 744 ms (1 it.) | 1801 / 3036 ms (2 it.) | 1086 / 1647 ms (1 it.) |
| extract + map / labels / partition | 238 / 17 / 176 ms (Chr.) | 425 / 53 / 693 ms | 175 / 23 / 670 ms |
| total prepare | 1.63 / 1.85 s | 3.1 / 5.1 s | 2.0 / 3.5 s |
| SVG nodes (discarded) / segment bytes | 12 380 / 2.1 MB | 47 365 / 10.0 MB | 48 986 / 10.0 MB |
| strip width / segments | 34 604 px / 18 | 176 935 px / 100 | 164 348 px / 86 |
| mapping | 1353/1353, 0 unmapped graphics, 8va 1/1 | 4875/4875, ottavas 31/31 | 5680/5680, 13/13 |
| callouts | 4 (0.3 %) | 0 | 3 / 0 |
| traversal ×2 max mounted segs / nodes / label nodes / cached | 4 / 4 791 / 304 / 4 | 4 / 2 898 / 195 / 4 | 4 / 3 352 / 250 / 4 |
| simulated practice (50 ms steps, smooth): frame p95 / max | 0.5 / 9.6 ms (WebKit 1 / 8) | 1.1 / 3.3 ms | 0.4 / 3.2 ms |
| long tasks during practice | none | none | none |

Mounting one segment (parse, style, layout) is the strip's one synchronous chunk while the music
scrolls. Reference piece, one measure per segment (PF6): 257 nodes, ≈ 3 ms on the Chromium 4×
stand-in (1 ms parse + 2 ms layout; worst 5 ms), ≈ 6 ms in WebKit on the dev machine (worst 12).
Before PF6 (1600 px segments carrying both neighboring measures): 996 nodes, 8.5 ms (worst 12)
and 8.2 ms (worst 13). A synchronous far seek mounts the visible segments at once. Real tablet
numbers are still needed (spec: desktop numbers are not proof).

## Spec coverage

Done: OSMD adapter via dynamic import; single horizontal staffline (incl. long scores); note ↔
graphic mapping with report (0 unmapped on the reference piece, all importer fixtures, both 500-bar scores);
ottava bracket mapping; clef/key/meter change positions + sticky edge; segmentation with crossing
marks; bounded mounting + LRU + counters; serializable layout + cache interface + key + validation;
StripView fixed cursor/scroll/zoom/drag-browse/return; learner targets and accepted notes;
ottava emphasis + offscreen reminder; collision-aware labels with
reserved space, per-note opacity, visible-label reporting; loop band/handles/tap selection/clear;
SVG sanitization; dark mode; harness + Playwright (Chromium + WebKit) + Vitest.

Done in WP12: label and measure-number widths from the real font (canvas, cached); measure
numbers placed clear of engraved marks (fixtures + reference piece: 0 ink overlaps, 24 on the reference piece at
the old fixed height) and kept as label obstacles.

Partial: pinch tested with synthetic pointers only;
sticky key signature after a change uses the engraved change glyph (cancellations dropped by
glyph count heuristics); `onSeekRequest` and a tap's `onCursorSeek` fire for any tap, the caller
decides whether seeking is allowed.

Left: iPad/MIDIWeb measurements; idle-time pre-parsing of upcoming segments; layout
re-preparation on `maxChars` change is the caller's job (`prepareLayout` with new sizing);
storage-backed `LayoutStore` (WP5) wiring; keyboard guide is WP3.

## Decisions / interpretations

- R1 refinement: OSMD `SheetMaximumWidth` must be raised for one-staffline layout.
- Spacing default 1.4 (label-aware); widen only when > 0.5 % of labels would need callouts;
  remaining callouts are the spec's "nearby stacked callout linked to the correct notes".
- Measure numbers drawn by the app above each bar ("12", "12 (pass 2)"), raised past engraved
  marks where needed (`ADAPTER_VERSION` pn-3 invalidates layouts cached with estimated widths).
  The layout keeps each bar's number and pass (`OccurrenceGeometry.number` / `pass`); the views
  format "(pass N)" when they mount a segment and again on a language change
  (`shared/scoreLanguage.ts`). Layouts cached before that draw their stored `label`. The number's
  reserved box keeps the width measured in the language the layout was prepared in.
- Unison twins in two voices share one label; microtones map by nearest pitch (relaxed).
- Zoom is capped so both staves always fit the strip height.
- The harness keeps a copy of the score-paper tokens (`tests/harness/theme.css`) until the
  shell's global.css lands; values are identical.
