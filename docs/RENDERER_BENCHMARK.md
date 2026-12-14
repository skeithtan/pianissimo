# Which renderer should Pianissimo use?

Experiment on 2 December 2026. The shipping comparator uses Preact 11.1.0 for the interface and 88-key guide, OSMD 2.2.1 to engrave MusicXML, and direct DOM/SVG updates for the strip and page. The five prototypes use the same score, input handling, animations, naming rules, and styles. All can be played in a local copy of Practice.

**Keep the shipping renderer and its browser-parsed score SVG.** Direct DOM was the fastest keyboard implementation in these trials, saving about 0.04 ms per dense update in WebKit. Changing UI frameworks left the expensive first-use label switch in place. A separate curve-sampling prototype cut the WebKit preparation of a 500-measure portrait score from 282 to 17 seconds and preserved its full normalized layout. The application opens a different engraved layout when all names turn on. That preparation and the number of systems mounted on distant portrait jumps are the higher-leverage targets.

## What changes in each prototype

| Implementation | How it draws |
| --- | --- |
| Shipping | Updates dirty notes and labels directly, draws correction SVGs imperatively, and renders the keyboard in Preact. |
| Framework-free | Reconciles keyed SVG elements with direct DOM operations. |
| Preact 11.1.0 | Renders score and keyboard SVG through Preact's virtual DOM. |
| Svelte 5.60.0 | Compiles a keyed SVG component and commits its changes synchronously. |
| Solid 1.9.20 | Uses signals and keyed lists with Solid's browser DOM renderer. |
| Lit HTML 3.3.3 | Updates keyed SVG templates and reuses unchanged scene nodes. |

Each proposal runs in two configurations. The first preserves the shipping browser parser for engraved SVG and changes the live layers and keyboard. The second also builds every static glyph with the selected backend when a segment enters the visible window. The full-glyph path pays to turn the app's stored SVG into framework input at mount time. These results apply to the existing score package representation. Routing, the Preact controls around the score, MIDI, audio, the practice engine, and OSMD are shared across builds.

## How to interpret the trials

- The target is smooth playback with equivalent notation and controls. A shorter average update can still drop a frame when a label switch or loop review begins. The playback test records actual gaps between animation callbacks, the score's progress, and a visible note's position as the glide hands back to normal playback.
- The 500-measure fixture has 4,875 mapped pitches. The 500-measure mount, update and seek trials use the same prepared score for every candidate in each browser and orientation. One warm-up precedes three measured trials in rotated order. The score-work trial is 1,150 × 500 CSS pixels in strip mode and 690 × 750 in page mode. The full Practice playback test uses 1,180 × 820 and 360 × 780.
- The host was an Apple M3 Mac with 16 GB of memory, macOS 27.2.1, and headless Playwright browsers. Score and playback timing use normal motion. The discrete glyph comparison uses Reduced Motion. Diagnostic screenshots freeze transitions, use a 1× pixel ratio, and use software rasterization in Chromium for exact comparisons. A frame gap is a display-scheduling proxy. The listening tests use the real transport with local, muted test output. Physical MIDI and tablet display latency require a connected device.
- The protocol and playable build instructions are in the [renderer lab](../scripts/renderer-lab/README.md).

## Playing, keyboard chords, and loop corrections

These timings use the shipping static SVG parser for all six versions. Review time includes computing positions, drawing 96 overlays and forcing layout. Keyboard time is the mean cost per update in a 48-update trial, summarized by the median of three trials. The p95 column pools frame-work observations across the three trials in the strip. All times are milliseconds.

| Renderer | WebKit live p95 | WebKit review, strip / page | Chromium review, strip / page | 12-note keyboard, WebKit / Chromium |
| --- | ---: | ---: | ---: | ---: |
| Shipping | 1 | 10 / 11 | 8.6 / 10.7 | 0.75 / 0.3 |
| Framework-free | 1 | 9 / 11 | 8.5 / 7.5 | 0.71 / 0.26 |
| Preact | 1 | 11 / 11 | 8.2 / 7.9 | 0.85 / 0.4 |
| Svelte | 1 | 21 / 17 | 13.9 / 15.7 | 1.62 / 0.76 |
| Solid | 1 | 11 / 13 | 9.4 / 10.6 | 1.08 / 0.47 |
| Lit | 1 | 13 / 11 | 8.7 / 10.8 | 0.96 / 0.39 |

In this renderer-only workload, WebKit spent 1 ms at p95 applying ordinary cursor and chord updates. The 8 ms budget applies to the whole app on the reference tablet. The shipping strip committed 96 marks in 10 ms. Its three subsequent frame intervals were 16–17 ms. In portrait the commit took 11 ms and the subsequent intervals were 20, 29 and 36 ms. The app staggers ring entrances by 40 ms. The commit and the full visible animation have different durations. On WebKit, Svelte took about twice as long as shipping to commit the strip corrections. The shipping and framework-free ranges overlapped. Direct DOM had the lowest dense-keyboard cost on both browsers, a saving of about 0.04 ms per update.

The real Repeat workflow also passed all twelve browser/candidate checks. Two wrong MIDI inputs produced the same two ring paths and the same mistake count for every renderer in each browser. Playing the opening chord started the next pass and cleared the rings. From the final key to the next frame after the rings and result card entered the DOM, the shipping version took 106 ms in WebKit and 89 ms in Chromium. This single observation includes the practice session’s completion and frame scheduling. The 96-mark table isolates rendering work.

A separate 48-measure portrait test kept all 96 marks on screen through the entire stagger, then cleared them. The 96 selected notes spanned ten bars. At 768 × 1,024 CSS pixels, **86 rings fit entirely inside the score viewport** and three more intersected its edge. They occupied all four vertical quarters. Every renderer produced matching paths within its browser, completed all 96 entrances and removals, and displayed the expected progression at 0.8 and 2.4 seconds.

In the shipping version, WebKit’s frame gap during the entrance was 18 ms at p95 with one 56 ms gap. Chromium’s was 16.8 ms at p95 with zero gaps over 25 ms. Framework-free WebKit recorded one 28 ms gap. These are single full-animation trials per candidate and browser, in fixed order. They establish that drawing a heavily marked page can hitch, with much less disruption than preparing an alternate portrait layout during playback.

## Visual and interaction checks

Opening, dark review, and cleared score images matched the shipping reference in both orientations for the hybrid and full-glyph configurations. These were 144 captured states including the reference captures. The checks compared decoded pixels, note and label identities, ring geometry, accessible actions and keyboard-driven seeking. Seven keyboard snapshots at two guide widths also matched in every measured trial. Ordinary Chromium GPU rendering occasionally varied on a few antialiased edge pixels, including two mismatches on repeated captures of the shipping strip against itself. The asserted Chromium comparisons used software rasterization. Timing used the normal compositor.

## Adding and removing score notes

Each candidate added one chord member in each of 24 measures and then removed those same notes. Both browsers mapped 234 → 258 → 234 notes, verified the highlighted opening chord each time and restored the original notehead geometry. In WebKit, median time for the entire insertion ranged from 150 to 168 ms across implementations, and removal ranged from 149 to 166 ms. The framework-free version took 151 ms to insert and 149 ms to remove. The shipping renderer took 151 ms and 150 ms. Most elapsed time went into importing and engraving the new score.

## Opening the 500-measure score

Both browser engines mapped all 4,875 notes. With room reserved for all note names, the strip produced 314 segments and the portrait page produced 312 systems. These figures come from one preparation per browser and orientation before the timed renderer rotations. The page width requested from the engraver was 650 CSS pixels. The number of systems and timings depend on that width.

| Shared preparation stage | WebKit strip | WebKit page | Chromium strip | Chromium page |
| --- | ---: | ---: | ---: | ---: |
| Engraving, seconds | 1.63 | 2.87 | 1.39 | 1.38 |
| Extracting geometry and mapping, seconds | 0.25 | 282.89 | 0.36 | 6.36 |
| Complete preparation, seconds | 2.78 | 286.97 | 2.56 | 8.45 |

The initial preparation measured here runs before any of the candidate frameworks draws the score. It explains why selecting a faster framework gives little leverage on a cold long-score opening.

### A preparation change that preserves the engraving

A separate prototype samples expensive SVG curves only where the layout requires their geometry (commit `970ef0b`). It retained the shipping score and keyboard renderer. The same 500-measure fixture and 650-pixel page width were prepared independently under the same browser build and settings. The complete normalized layout matched for every engine and orientation, including the SVG strings, placement boxes, shared noteheads, labels, and all 4,875 mapped pitches. The comparison normalizes measurement timings, renderer version and autogenerated graphic identifiers.

| Complete preparation in seconds | Shipping comparator in paired run | Selective curve sampling |
| --- | ---: | ---: |
| WebKit strip | 3.13 | 3.16 |
| WebKit portrait | 281.99 | **16.99** |
| Chromium strip | 2.08 | 1.90 |
| Chromium portrait | 8.21 | **2.66** |

This was one preparation per configuration. In WebKit portrait the change saved 265 seconds, about 94%, on this score. The result justifies testing the same change on the reference tablet and on a wider set of imported scores.

## Switching all note names on and off during Listen

On the 96-measure score, both spacing layouts were already prepared. Each cell gives the median of three trials’ worst frame gaps in milliseconds, first for turning names **on**, then for turning them **off**. A 60 Hz frame lasts 16.7 ms. The timer spans activation of the note-name control through the end of the actual transition. It starts after opening the menu. In these trials, the probe also tracked up to four visible noteheads to verify the handoff.

| Renderer | WebKit landscape | WebKit portrait | Chromium landscape | Chromium portrait |
| --- | ---: | ---: | ---: | ---: |
| Shipping | 60 / 39 | 68 / 35 | 16.8 / 16.8 | 16.8 / 16.8 |
| Framework-free | 51 / 37 | 67 / 39 | 16.8 / 16.8 | 16.8 / 16.8 |
| Preact | 70 / 31 | 74 / 42 | 16.8 / 16.8 | 16.8 / 16.8 |
| Svelte | 86 / 33 | 72 / 41 | 16.8 / 16.8 | 33.4 / 16.8 |
| Solid | 72 / 38 | 67 / 40 | 16.7 / 16.8 | 16.8 / 16.8 |
| Lit | 69 / 42 | 73 / 40 | 16.8 / 16.8 | 16.8 / 16.8 |

All 144 switches completed, the transport advanced, and the same visible note handed off within the allowance of its playback motion plus 2 CSS pixels. WebKit recorded gaps over 25 ms with every implementation. In Chromium, the shipping renderer had zero such gaps across both orientations.

With an empty alternate-layout cache, the first All action started a new engraving in every trial. The table gives the longest single frame gap during that first action. Each candidate ran once per browser and orientation. The first attempted WebKit portrait probe ended between engraving and layout installation. A repeated trial kept recording until the actual glide finished, and all six passed the final labels, playback progress, and note handoff checks.

| First use on the 96-measure score | Shipping | Range across all six |
| --- | ---: | ---: |
| WebKit, landscape | 132 ms | 130–146 ms |
| WebKit, portrait | 16.71 s | 15.11–17.59 s |
| Chromium, landscape | 100 ms | 67–117 ms |
| Chromium, portrait | 917 ms | 867–917 ms |

Afterward each build made four more prepared switches with the positional probe disabled. All 48 WebKit switches exceeded 25 ms. The shipping version's worst interval for each of those eight switches ranged from 31 to 54 ms, compared with 18–22 ms maxima in the immediately preceding steady playback windows. Chromium exceeded 25 ms once across its 48 switches. WebKit’s visible pause during the first portrait switch and its shorter gaps on later switches are distinct costs. Both need attention for continuous listening.

The isolated curve-sampling prototype also ran the same first-use 96-measure portrait test with the shipping rendering framework. The worst WebKit frame gap fell from **16.71 s to 1.44 s** and time to the first glide frame fell from 17.49 s to 3.14 s. Chromium’s worst gap fell from 917 ms to 300 ms. The two switches passed the same functional and note handoff checks in each browser. These are single trials per build and browser. The optimized WebKit run still missed frames on all four subsequent prepared switches. Continuous playback requires moving or breaking up the remaining synchronous work and reducing the layout-swap cost.

## Distant jumps in portrait

Six rapid jumps through the 500-measure score exposed a separate source of stalls. At its peak every renderer mounted 297 of the 312 portrait systems. The strip peaked at five of 314 segments. On WebKit, the shipping renderer’s six position-specific median times were 48, 177, 213, 21, 14 and 6 ms. The pooled p95 was 228 ms.

During an animated portrait jump the page marks every system between the starting and ending viewports as immediately required. Those systems bypass the per-frame mounting budget. An overview jump or a long loop wrap can reach the same code. The exact peak above comes from the rapid-jump test. The four-entry detached-system cache remained within its limit. A promising change would track the moving viewport and verify that it stays filled throughout the existing glide.

## Giving the framework every engraved glyph

The full-notation trial makes each backend construct and dispose of the engraved notation as well as the live score layers. Each cell gives the median labeled mount / median discrete seek in milliseconds. There were three measured mounts and 18 seeks per cell. All jumps used Reduced Motion and filled the visible window and overscan so each implementation had identical work. Across 432 measured destinations, all renderers matched the expected ordered notehead groups, destination notes and visible segment set. The normal-motion experiment above measures the moving viewport separately.

| Renderer | WebKit strip | WebKit page | Chromium strip | Chromium page |
| --- | ---: | ---: | ---: | ---: |
| Shipping | 13 / 10 | 15 / 17 | 6.3 / 4.8 | 6.4 / 6.5 |
| Framework-free | 13 / 13 | 22 / 21.5 | 6.8 / 5.5 | 8.2 / 8.6 |
| Preact | 14 / 13 | 20 / 23.5 | 6.2 / 5.8 | 9.6 / 10.2 |
| Svelte | 20 / 22.5 | 32 / 42 | 10.8 / 11.8 | 18.5 / 23.9 |
| Solid | 14 / 13.5 | 22 / 26 | 7.0 / 6.4 | 9.3 / 11.2 |
| Lit | 14 / 16 | 22 / 26.5 | 7.6 / 6.7 | 11.8 / 13.1 |

The shipping SVG parser had the quickest typical seeks in all four comparisons. Among the full-notation alternatives, framework-free had the quickest typical portrait seeks. Every candidate preserved the sampled score appearance, keyboard controls, segment mappings, and teardown checks.

## Indexing the obstacles around mistake marks

The correction layout searches for nearby notes, labels and other occupied space. An experimental index groups 10,281 entries by system and horizontal extent, then performs the existing placement calculation on the relevant entries. Each orientation verified the complete geometry for 322 marks across opening, middle, end and mixed batches. All shapes matched the shipping algorithm.

| Geometry for 96 marks | Shipping | First use including index build | Subsequent use |
| --- | ---: | ---: | ---: |
| WebKit strip | 3 ms | 1 ms | Below 1 ms resolution |
| WebKit page | 4 ms | 2 ms | Below 1 ms resolution |
| Chromium strip | 2.9 ms | 0.9 ms | 0.1 ms |
| Chromium page | 3.0 ms | 1.8 ms | 0.1 ms |

These are medians across three fresh indexes per browser and mode. Each warmed comparison alternates the order of the two placement algorithms over nine samples. The index improves the geometry portion of the review. The 96 ring insertions, browser layout and staggered animation still incur their own costs.

The [raw browser measurements](../scripts/renderer-lab/results/desktop-2026-12-02.json.gz) include individual operation timings, frame intervals, layout fingerprints, visual comparison hashes, trial order, and the original diagnostic runs. The [lab protocol](../scripts/renderer-lab/README.md) includes the command to summarize that archive.
