# src/ui — design tokens and shared controls

Small purpose-built controls (no component suite), system fonts, CSS Modules. Every interactive
control is at least 44 px (`--touch` = 48 px). Color is never the only cue.

## Tokens (`global.css`)

Olive light and dark palettes (U49), rounded controls, and
color (light, dark via `prefers-color-scheme` and `[data-theme]`; surfaces `--bg` <
`--bg-elevated` and `--bg-sunken` < `--bg-raised`, stepping lighter with elevation in dark mode;
accent as text `--accent` versus fill `--accent-fill` + `--accent-fg`; `--scrim`, A17).
`--practice-surface` keeps footer/keyboard controls on the themed surface when the score is pinned
light. `--hand-control-left/right` brighten enabled hand fills and glyphs in dark mode without
changing the semantic note colors or darker L/R badge fills. `--lid` tints a chosen
option and `--lid-chosen` the one in a `quiet` control; `--lid-note*` / `--lid-played*` are the notes drawn in the overview (U154, U192), `--fill` a filled control on the score's
surface (U155), `--tile-*` the Library's rows (U157) and `--tile-fill-*` a button in a row's color (U225), `--font-title` the face of titles. Pinned light paper scopes the existing light
semantic inks to `.pn-strip` (including portrait), leaving the surrounding UI theme unchanged.
**Glass** (`glass.css`, U193): give whatever floats over the score or a page the class `glass`, with `glass-panel` when it
holds controls and small print, or `glass-neutral` when it tells something (the result, a notice); `glass-under` when it holds a
popover (the file says why); `glass-bar` for a bar a page scrolls under (`--bar-ground` is that page's color), with `glass-top` at the screen's top edge (U222). `--glass*` are
its flat tints and rim, `--glass-clear` the one for a piece with a hue of its own, `--glass-accent` the strong one, `--glass-filter` what the
blur does to what is behind (on light it also grays and fades it), `--glass-filter-broad` the one for menus; bars, the open result, the Repeat panel and the loop's handles each have
their own (`-bar`, `-result`, `-repeat`, `-handle`), all tuned by the user (U193),
`--glass-ink` / `--glass-muted` its words: solid by default, see-through where the browser can blur. A piece with its own tint
sets `background-color` only. Fade a glass piece by its own opacity, never its parent's: there it would have nothing to blur.

**The status bar** (`TopEdge.tsx`, U219): what covers a phone's screen to its top edge names its ground there, or iOS blurs the header.
`Sheet` does it by itself (`topGround` while something in it has another color there); something in the page calls `coverTopEdge` while it is open.

Other tokens include **type scale** (`--text-xs`
… `--text-2xl`), **spacing** (`--space-1` … `--space-7`), **elevation** (`--shadow`,
`--shadow-sheet`, `--shadow-toast`), z-layers (`--z-bar`, `--z-flash`, `--z-toast`) and **motion**:

| Token | Use |
| --- | --- |
| `--dur-fast` 140 ms, `--dur-base` 200 ms, `--dur-slow` 300 ms | state changes, entrances |
| `--dur-hint-fade` 300 ms | label / hint fades (spec default) |
| `--ease-standard`, `--ease-out`, `--ease-in` | transitions, entrances, decays |

`prefers-reduced-motion` shortens the durations (never zero: a short fade still signals change) and
stops keyframe movement. `motion.ts` mirrors them for JS (`HINT_FADE_MS`, `fadeDuration`,
`prefersReducedMotion`).

Touch-capable devices (`any-pointer: coarse`) cannot select UI text (U58). Inputs, textareas,
and editable content keep normal text selection and editing. Desktop selection and native
link/editing menus are unchanged.

## Controls (`controls.tsx`)

`Button`, `Segmented` (radio group with arrow keys and roving tab index; an option may be `disabled`: dimmed, skipped by the arrows, U92; `quiet`: a thin tone-on-tone capsule, U154), `Toggle`, `Field`,
`Slider`, `Sheet` (modal dialog that fades with its contents, restores focus, also through a sheet it led to, then calls `onClosed`), `Notice`. A sheet supports
`wide`, `tall`, `side` (the end side, its subject beside it), and `flush` variants. `sheetOverlay.ts` knows the topmost
open sheet, which draws the app's toasts: outside it they would be inert and under its backdrop. Its `className` can set a custom width cap using
`--sheet-width`. No big shadows (U12): sheets, the tempo popover and the selected segment use
a 1 px `--border` edge.
`icons.tsx` adds `hand`, `handLeft`, `plus`, `minus`, `forward`, and `record` (a filled circle that is
always the danger red, on every Record performance button).

## Fades (`fade.tsx`) — hints and overlays never vanish abruptly

- `useFadePresence(visible, ms)` -> `{ mounted, phase, style }`: stays mounted while opacity
  transitions to 0, then unmounts; showing again mid-fade cancels the removal and the opacity
  returns from where it was.
- `<Fade show ms>` wrapper, and `useFadeList(items, ms)` for keyed lists (toasts).
- `<Reveal show>` (`Reveal.tsx`): a row or card that opens and folds in place; what is under it glides. `across` opens it sideways.
- `glide.ts`: `useSlidingChoice` slides the mark behind the chosen option, `useGlidingWidth` a readout's width (U207).
- Used by toasts, `Sheet`, the capability banner, the tempo popover and overlays. Use it
  for the keyboard-guide panel hide too. Reduced motion shortens the fade to 90 ms.

## Practice controls

| Component | Notes |
| --- | --- |
| `WrongNoteFlash` | Full-viewport, pointer-inert red damage vignette with a transparent center. Drive with `trigger` + `until` or `onReady(handle)` → `hit(now?, untilMs?, { soft? })` / `clear()`. `soft` (a too-early press) peaks at `SOFT_FLASH_PEAK` (0.35) with an 80% decay and never lifts a full flash already showing (two layers, the larger shows). One rAF loop writes opacity only; there is no shake, scaling or view transform. The envelope rises in ~50 ms and decays over ~300 ms; repeat attacks extend it without strobing. No generic wrong-key chip (U30). |
| `HandToggles` | `[left hand] [main button] [right hand]` with `hands: LearnerHands`, `onHandsChange`, `onOnlyHand` (a tap on the only lit hand, which stays on, U141), `onText` / `offText` (the mode's words in the tooltips), `playing`, `onPlayPause`, `playLabel`, `handsDisabled?`, `playDisabled?`, `handClass?` (extra class on the two hand toggles; Practice fades them while playing), `compact?` (a phone's bar). Both on = both, one = that hand. No caption (U12): `aria-pressed`, L/R badge, tooltip, hand color tokens. Pure helpers: `handIsOn`, `toggledHands`. |
| `ScoreOverview` | The whole unfolded piece drawn from its `notes`, scrubbable (U154): `measures` (`{start, duration}` in whole notes), `position`, `loop`, `onScrub(occ)` (rAF-throttled; tap seeks at once), `disabled`, `describe`. `role="slider"` with `aria-valuetext` "Bar 12 of 59", arrow / Home / End keys. No visible bar counter (U50). Playback only changes three transforms (the window over the played notes, the drawing inside it, the marker); the drawing and the tick path are built once per `measures` and width. Height, room for the section names (`--overview-sections`) and colors come from `--overview-*` (focus mode's are in the Practice styles). `--overview-ticks: 0` hides the bar marks, as in the header (U192). Loop is inclusive of both bars (a note-level loop's exact `start` / `end` are placed inside their bars, linear in time, `loopExtent(…, start?, end?)`), a pale band with its notes dark. Optional `onLoopChange(loop)`: the shown loop gets two edge handles (`role="slider"`, "Overview loop start" / "Overview loop end", test ids `overview-loop-start` / `overview-loop-end`) that drag a whole bar at a time (rAF-throttled, once per bar change, final value on release; `dragLoopEdge`) or step with Left / Right; the dragged edge drops its note-level position, the other keeps it; never crossing, never leaving the piece. A handle press never seeks. Optional `marks` (`{occ, position}`) are red dots under the notes (U227): a press within 20 px of one calls `onMark(occ)` instead of `onScrub`, and `marksText` is spoken after the position. |
| `LoopSteppers` + `loopStep.ts` | "Loop start" / "Loop end" with whole-bar steps only (‹ ›, one chevron each): `[‹] value [›]`, all 44 px (U22 revised 2026-10-31). `currentOcc` is the bar under the cursor line in the current view (the browse position while inspecting). No loop: only start-earlier (creates `[cur-1, cur]`) and end-later (creates `[cur, cur+1]`) work. With a loop: a step moves an edge to the next barline (a note-level edge set with the strip's handles first snaps to its own bar's barline), never past the other edge (one-bar minimum) or out of `0..lastOcc`. `edgeLabel(loop, edge)` names note-level edges ("Bar 12, beat 3"). Pure `stepLoop`, `loopStepAvailability`. |
| `TempoControl` + `speed.ts` | `[-] 100% / ♩ = 72 [+]`; hold to repeat after 400 ms; 5-point grid (off-grid values step to the next grid value), 5%–400%. Tap the value for presets 50–200 %, slider, custom entry as multiplier / percent / BPM of the shown beat unit (`parseSpeedInput`; rejects zero, negative, non-finite, unparseable, out of range), reset. `noTempo` shows "Set tempo…" and calls `onRequestTempo`. Pure `stepMultiplier`, `parseSpeedInput`, `formatSpeedPercent`, `formatBpm`. |

The Practice view decides what a change means during a scored attempt (interrupt) for tempo,
loop and hand changes: these controls only report them.

`noteDrawing.ts` (U154, U157): a piece drawn from its notes, one SVG path per hand. `overviewNotes` is the
whole piece on the overview's time scale, `openingOf` / `openingNotes` the opening bars a Library row keeps.

## Tests

`*.test.ts(x)` beside each module (happy-dom for components; `views/shared/testing.ts` has the
helpers). `npx vitest run src/ui`.
