import { readFileSync, readdirSync, statSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { join } from 'node:path'

const folder = process.argv[2] ?? process.env.LAB_BROWSER_OUTPUT
if (!folder) throw new Error('Pass the directory containing the browser measurements')
const archive = statSync(folder).isFile() ? JSON.parse(gunzipSync(readFileSync(folder)).toString()) : null
const files = archive ? Object.keys(archive) : readdirSync(folder)
const load = (file) => (archive ? archive[file] : JSON.parse(readFileSync(join(folder, file), 'utf8')))
const byPrefix = (prefix) => files.filter((f) => f.startsWith(prefix) && f.endsWith('.json')).map(load)
const median = (values) => {
  const x = values.toSorted((a, b) => a - b)
  return x.length ? (x[Math.floor((x.length - 1) / 2)] + x[Math.ceil((x.length - 1) / 2)]) / 2 : null
}
const p95 = (values) => values.toSorted((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] ?? null
const typical = (rows, key) => median(rows.map((r) => r[key]).filter(Number.isFinite))
const candidates = ['current', 'vanilla', 'preact', 'svelte', 'solid', 'lit']
const playbackBars = Number(process.env.LAB_PLAYBACK_BARS ?? 96)
const playback = byPrefix('playback-').filter((r) => r.bars === playbackBars)
const loops = byPrefix('review-')
const output = {}
for (const name of ['webkit', 'chromium']) {
  const score = load('score-' + name + '.json')
  const complete = files.includes('notation-' + name + '.json') ? load('notation-' + name + '.json') : null
  const dense = files.includes('dense-review-' + name + '.json') ? load('dense-review-' + name + '.json') : null
  const report = {}
  for (const candidate of candidates) {
    const keys = score.keyboards.filter((r) => r.candidate === candidate)
    const edits = score.edits.filter((r) => r.candidate === candidate)
    const review = loops.filter((r) => r.browser === name && r.candidate === candidate)
    const byMode = {}
    for (const mode of ['strip', 'page']) {
      const rows = score.rows.filter((r) => r.candidate === candidate && r.mode === mode)
      const seek = rows.flatMap((r) => r.seeks)
      const notation = complete?.results.filter((r) => r.candidate === candidate && r.mode === mode) ?? []
      const playbackRuns = playback.filter(
        (r) =>
          r.browser === name && r.candidate === candidate && r.mode === (mode === 'page' ? 'portrait' : 'landscape'),
      )
      const playbackModes = {}
      for (const cache of ['warm', 'first-action']) {
        const runs = playbackRuns.filter((r) => r.cache === cache)
        const toggles = runs
          .filter((r) => !r.failure)
          .flatMap((r) => r.toggles)
          .filter((t) => t.complete)
        const controls = runs.filter((r) => !r.failure).flatMap((r) => r.frameControls ?? [])
        const on = toggles.filter((t) => t.name === 'All')
        const off = toggles.filter((t) => t.name === 'Off')
        const gaps = toggles.flatMap((t) => t.frameGapsMs)
        playbackModes[cache] = {
          runs: runs.length,
          frameOnlySwitches: controls.length,
          frameOnlyOver25: controls.filter((t) => t.worstFrameMs > 25).length,
          frameOnlyMaxMs: controls.length ? Math.max(...controls.map((t) => t.worstFrameMs)) : null,
          precedingSteadyMaxMs: controls.length ? Math.max(...controls.flatMap((t) => t.steadyGapsMs)) : null,
          failures: runs.filter((r) => r.failure).length,
          frameGaps: gaps.length,
          gapsOver25: gaps.filter((t) => t > 25).length,
          p95: p95(gaps),
          worst: gaps.length ? Math.max(...gaps) : null,
          allTypicalWorst: typical(on, 'worstFrameMs'),
          offTypicalWorst: typical(off, 'worstFrameMs'),
          allStartMs: typical(on, 'clickToFirstOverlayFrameMs'),
          offStartMs: typical(off, 'clickToFirstOverlayFrameMs'),
          engravingDuring: on.filter((t) => t.preparation === 'started-during-toggle').length,
        }
      }
      byMode[mode] = {
        mountMs: typical(rows, 'mountMs'),
        labelsOnMs: typical(rows, 'firstOnMs'),
        labelsOffMs: typical(rows, 'offMs'),
        seekMs: median(seek),
        seekP95: p95(seek),
        frameWorkP95: p95(rows.flatMap((r) => r.work)),
        naturalGapP95: p95(rows.flatMap((r) => r.gaps)),
        maxMounted: Math.max(...rows.map((r) => r.maxMounted)),
        maxCached: Math.max(...rows.map((r) => r.maxCached)),
        reviewMs: typical(rows, 'drawMs'),
        geometryMs: typical(rows, 'geometryMs'),
        reviewFrameMs: typical(rows, 'reviewFrameMs'),
        fullMountMs: typical(notation, 'mountMs'),
        fullSeekMs: median(notation.flatMap((r) => r.seeks)),
        playback: playbackModes,
      }
    }
    const animated = dense?.results.find((r) => r.candidate === candidate)
    report[candidate] = {
      animatedReview: animated
        ? {
            rings: animated.total,
            fullyVisible: animated.fullyInside,
            enteringP95Ms: animated.entranceP95,
            enteringWorstMs: animated.entranceWorst,
            gapsOver25: animated.framesOver25,
          }
        : null,
      byMode,
      keyboard: Object.fromEntries(Object.keys(keys[0].timings).map((k) => [k, median(keys.map((r) => r.timings[k]))])),
      edit: Object.fromEntries(
        ['inserted', 'removed'].map((stage) => [
          stage,
          { totalMs: median(edits.map((r) => r[stage].totalMs)), mountMs: median(edits.map((r) => r[stage].mountMs)) },
        ]),
      ),
      actualLoop: {
        runs: review.length,
        ringDomMs: typical(review, 'toRingDomMs'),
        nextFrameMs: typical(review, 'toFirstReviewFrameMs'),
      },
    }
  }
  output[name] = { version: score.browser, bars: score.bars, rounds: score.rounds, report }
}
console.log(
  JSON.stringify(output, (_, value) => (typeof value === 'number' ? Math.round(value * 1000) / 1000 : value), 2),
)
