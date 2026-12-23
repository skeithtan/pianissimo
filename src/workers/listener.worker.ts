/**
 * Microphone listener worker entry (DECISIONS P43): the sound is analyzed here, never on the main
 * thread. All logic lives in `core/hearing/workerHandler.ts`.
 */
import type { ListenerRequest } from '../core/hearing/protocol'
import { createListenerHandler } from '../core/hearing/workerHandler'

declare const self: DedicatedWorkerGlobalScope

const handle = createListenerHandler((message) => self.postMessage(message))

self.onmessage = (event: MessageEvent<ListenerRequest>) => {
  handle(event.data)
}
