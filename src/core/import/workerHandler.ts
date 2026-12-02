/**
 * The import worker's message handler, independent of the worker global so it can be tested
 * in-process. Each job is stateless: it receives the file bytes, runs the pipeline, posts the
 * result and drops every reference (parsed trees, buffers) when it returns (spec: "Release
 * import-worker resources and temporary buffers after each job").
 */
import { toImportFailure } from './errors'
import { buildScorePackage, type BuildResult, type ImportStage, inspectSource } from './pipeline'
import type { BuiltWithoutBytes, ImportWorkerRequest, ImportWorkerResponse } from './protocol'

export type PostResponse = (message: ImportWorkerResponse) => void

/** The main thread already owns the source bytes. */
function withoutBytes(result: BuildResult): BuiltWithoutBytes {
  const { bytes: _bytes, ...source } = result.source
  return { package: result.package, summary: result.summary, source }
}

export function createImportWorkerHandler(
  post: PostResponse,
  signal?: AbortSignal,
): (request: ImportWorkerRequest) => Promise<void> {
  const canceled = new Set<number>()
  const send = (job: number, message: ImportWorkerResponse) => {
    if (!canceled.has(job)) post(message)
  }
  return async (request) => {
    if (request.type === 'cancel') {
      canceled.add(request.job)
      return
    }
    const { job } = request
    const onProgress = (stage: ImportStage, fraction: number) => send(job, { type: 'progress', job, stage, fraction })
    const options = { onProgress, ...(request.limits ? { limits: request.limits } : {}), ...(signal ? { signal } : {}) }
    try {
      if (request.type === 'inspect') {
        const importedAt = request.buildSuggestedAt
        const { built, ...result } = await inspectSource(
          { name: request.fileName, bytes: request.bytes },
          {
            ...options,
            ...(importedAt === undefined
              ? {}
              : {
                  buildSuggested: true,
                  now: () => importedAt,
                  onBuildProgress: (stage, fraction) =>
                    send(job, { type: 'progress', job, stage, fraction, building: true }),
                }),
          },
        )
        send(job, { type: 'inspected', job, result, ...(built ? { built: withoutBytes(built) } : {}) })
      } else {
        const r = await buildScorePackage({ name: request.fileName, bytes: request.bytes }, request.selection, {
          ...options,
          now: () => request.importedAt,
        })
        send(job, {
          type: 'built',
          job,
          result: withoutBytes(r),
        })
      }
    } catch (err) {
      send(job, { type: 'failed', job, failure: toImportFailure(err) })
    } finally {
      canceled.delete(job)
    }
  }
}
