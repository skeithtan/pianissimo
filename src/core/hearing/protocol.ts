/**
 * Messages between the microphone's main-thread side (`app/audio/micListener.ts`) and its worker
 * (`workers/listener.worker.ts`, logic in `workerHandler.ts`). The worker knows nothing of the score:
 * it hears keys, and the session's follower decides where the player is.
 */
export type ListenerRequest =
  /** Samples are ignored until `resume`. */
  | { readonly type: 'pause' }
  /** Listen again; what sounded before the pause is forgotten. */
  | { readonly type: 'resume' }
  /** Mono samples from the microphone (any block size). `time`: when the block ended (ms, the sender's clock). */
  | { readonly type: 'samples'; readonly samples: Float32Array; readonly sampleRate: number; readonly time: number }

export type ListenerResponse =
  /**
   * Keys were struck at `time` (ms, the sender's clock): per key the log-likelihood ratio that it was.
   * `more`: the latest strike is better known (the rest of a chord), rather than another.
   */
  | { readonly type: 'strike'; readonly time: number; readonly odds: Float32Array; readonly more: boolean }
  | { readonly type: 'error'; readonly message: string }
