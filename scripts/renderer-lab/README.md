# Score renderer comparison

This lab builds a playable copy of Pianissimo and a benchmark harness. The shipping comparator uses Preact for the interface and keyboard and imperative DOM/SVG for the score. Five alternatives draw the changing score layers and 88-key board with native DOM, Preact, Svelte, Solid, or Lit. Each runs in the actual Practice screen. The application still owns MIDI, playback, routing, input gestures, accessibility, and animation timing. All six share OSMD engraving, sanitized static notation, notation virtualization, score geometry, and the original styles. This isolates an achievable renderer migration while preserving musical behavior.

## Run

From the repository root, install the app dependencies and the separate, pinned lab packages. Install Playwright's matching Chromium and WebKit browsers if needed.

```sh
npm ci
npm ci --prefix scripts/renderer-lab
npx playwright install chromium webkit
export LAB_BROWSER_OUTPUT="${TMPDIR:-/tmp}/pianissimo-renderer-results"
npx playwright test -c scripts/renderer-lab/playwright.config.ts parity.spec.ts
npx playwright test -c scripts/renderer-lab/playwright.config.ts score.spec.ts
LAB_PLAYBACK_BARS=96 LAB_PLAYBACK_ROUNDS=3 npx playwright test -c scripts/renderer-lab/playwright.config.ts playback.spec.ts
LAB_PLAYBACK_BARS=96 LAB_PLAYBACK_COLD=1 npx playwright test -c scripts/renderer-lab/playwright.config.ts playback.spec.ts
npx playwright test -c scripts/renderer-lab/playwright.config.ts loop-review.spec.ts
```

The runner builds into the system temporary directory and starts a local preview. It runs one silent headless browser at a time. Leave the machine idle during timing. Each test writes JSON in the output directory. Set `LAB_ROUNDS` (default 3) and `LAB_BARS` (default 500) to change the score stress test. Record browser versions, device, viewport and display conditions with results.

To play any prototype manually, run the following and open the preview with `?renderer=current`, `vanilla`, `preact`, `svelte`, `solid`, or `lit` as the renderer parameter value.

```sh
npx vite build -c scripts/renderer-lab/vite.config.mjs
npx vite preview -c scripts/renderer-lab/vite.config.mjs --port 4196
```

## Workloads and acceptance

| Workload | Fixed input and measurement |
| --- | --- |
| Visual and interaction parity | Generate a 24-measure score. Compare decoded screenshot pixels in each browser against the shipping score at opening, dark review, and after clearing, in strip and page views. Check visible IDs, labels, ring geometry, accessible controls, keyboard seek callbacks and teardown. Compare seven keyboard SVG and accessibility snapshots at wide and compact widths. |
| Playback with all names on and off | Start Listen from the actual Practice controls. Select All and then Off. Measure frame intervals, number over 25 ms, click to first animated frame, and the final handoff from the animation back to the moving score. Require playback progress, a visible in-progress glide, correct final labels and a continuous handoff of the same visible note. Run both a prepared alternate layout and a first-action trial. Observe whether engraving actually began. |
| 500-measure strip and page | Use the same prepared score for each candidate in a browser and orientation. Mount, show every note name, remove names, advance the playhead with chord changes over 48 animation frames, perform six long and return seeks, and destroy. Measure browser-side work, frame gaps, number of mounted segments and detached cache bounds. Force layout on the measured static operations. |
| Dense loop corrections | Set 96 review marks in the opening twelve bars of a 500-measure score. Measure the live view's actual correction-placement computation, total synchronous update through layout, next frame interval and the removal request. Check that all rings appear and finish leaving. The real-app companion test separately completes a loop with simulated MIDI mistakes, observes the result card and rings, and plays the next pass. |
| Insert and remove actual pitches | Add a chord member in each of 24 measures, then remove the same 24. Reimport and re-engrave each score. Verify the opening chord, all notehead mappings, restored geometry and teardown. Record import, preparation and labeled mount separately. The app's normal score-input path is MusicXML import. |
| Keyboard workload | Replay 48 three-key and 48 twelve-key chord changes, resize the 88-key guide from 960 to 375 CSS pixels, hide note names, hide the guide, and release all keys. Include forced SVG layout in each update. |

For the large-score trials, warm each implementation once, then rotate order across measured blocks and browser engines. Report the typical trial and tail latencies separately. A `requestAnimationFrame` interval includes browser scheduling and rendering work between callback timestamps. It estimates visible hitches. Measuring speaker latency and display scanout requires physical instrumentation. The app targets the 95th percentile of app work within 8 ms per visual frame on the reference tablet. A 25 ms gap is a diagnostic threshold for a missed 60 Hz refresh. Keep score-edit preparation distinct from live playback. Prefer the shipping implementation when improvements overlap timing variation, depend on the browser, or fail visual or interaction parity.

The Svelte adapter uses compiled keyed SVG elements, Solid uses its synchronous fine-grained browser renderer, and Lit uses keyed SVG templates. All receive the same immutable score updates. The framework-free comparator patches keyed native SVG nodes. The shipping renderer updates only the changed notes directly. Results describe these implementations and this workload. [Svelte compiler overview](https://svelte.dev/docs/svelte/overview) · [Lit keyed lists](https://lit.dev/docs/templates/lists/).

## Rendering the whole engraving

The main comparison uses the browser's fast parser for the static notation under each live overlay. A second mode lets each proposed backend construct every notehead, stem, beam, staff line and other sanitized SVG element inside newly mounted segments. Add `&notation=scene` to the playable prototype URL. The complete-notation trial includes input conversion, actual framework insertion, laid-out labels, distant jumps, returns, mapped IDs, and bounded cache eviction. It uses the same prepared score, both orientations, all six implementations and the same rotated blocks. The baseline uses its shipping parser in both comparisons.

```sh
npx playwright test -c scripts/renderer-lab/playwright.config.ts notation.spec.ts
LAB_NOTATION=scene npx playwright test -c scripts/renderer-lab/playwright.config.ts parity.spec.ts
```

The notation trial also compares the shipping correction-placement algorithm with an index of obstacles grouped by system and horizontal extent. It checks complete shape equality before reporting separately the index construction, first-use cost, and repeated placement times.

To compare a separate engraving implementation against the same 500-measure layouts, run the notation trial, then run `node scripts/renderer-lab/compare-preparation.mjs <second-checkout> "$LAB_BROWSER_OUTPUT" webkit` (or `chromium`). The second checkout needs its usual application dependencies. This verifies every serializable layout field after normalizing timing values, the renderer version, and generated graphic IDs. The SVG, written note positions, label boxes, shared-head relationships and reachable markup all contribute to the hash.

Each first-action playback test continues for two further Off → All → Off cycles. This control samples frame timestamps with the note-position probe disabled and records 24 steady frames just before each click. The default Chromium image comparison uses software rasterization. Timing uses normal rendering. Set `LAB_RASTER_CONTROL=1` for repeated shipping screenshots with normal Chromium compositing.

Use `node scripts/renderer-lab/summarize.mjs "$LAB_BROWSER_OUTPUT"` for medians, tails, frame gaps, failures, and independent edit/mount timings. The same command reads the published compressed JSON results archive. The default playback summary selects the 96-measure score. Set `LAB_PLAYBACK_BARS` when summarizing another fixture.

Run `npx playwright test -c scripts/renderer-lab/playwright.config.ts dense-review.spec.ts` for the full portrait annotation animation. It keeps all 96 marks for the complete stagger, records animation events and frame intervals, counts fully visible paths inside the clipped score, and clears the review.

The full-glyph mount comparison uses discrete jumps with Reduced Motion and fills the entire visible window and overscan at each destination. It checks the ordered notehead groups in each mounted segment against its stored SVG. The separate score-work and Listen trials use normal motion to measure production seek behavior and playback continuity.

To reproduce the curve-sampling playback comparison, use a second checkout of the lab with only the curve-sampling change (`970ef0b`) applied to the app. In that checkout run the first-action playback command with `LAB_PORT=4197`, a distinct `LAB_DIST` and `LAB_BROWSER_OUTPUT`, `LAB_CANDIDATE=current` and the Playwright filter `--grep portrait`. This measures the actual Practice switch independently of the 500-measure preparation harness.
