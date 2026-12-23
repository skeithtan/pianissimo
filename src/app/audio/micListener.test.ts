import { describe, expect, it } from 'vitest'
import type { HeardStrike } from '../../core/engine/follow'
import type { ListenerRequest, ListenerResponse } from '../../core/hearing/protocol'
import {
  type ListenerWorkerLike,
  MIC_FAILED,
  MIC_LOST,
  type MicCapture,
  createMicListener,
  microphoneSupported,
} from './micListener'

class FakeWorker implements ListenerWorkerLike {
  posted: ListenerRequest[] = []
  transfers: (Transferable[] | undefined)[] = []
  onmessage: ((event: { data: ListenerResponse }) => void) | null = null
  onerror: ((event: { message?: string }) => void) | null = null
  terminated = false
  postMessage(message: ListenerRequest, transfer?: Transferable[]): void {
    this.posted.push(message)
    this.transfers.push(transfer)
  }
  terminate(): void {
    this.terminated = true
  }
}

function setup(captureFails?: Error) {
  const worker = new FakeWorker()
  const port: MicCapture['port'] = { onmessage: null }
  let closed = 0
  let woken = 0
  let captureLost: (() => void) | null = null
  const capture = async (onLost: () => void): Promise<MicCapture> => {
    if (captureFails) throw captureFails
    captureLost = onLost
    return { port, close: () => closed++, wake: () => woken++ }
  }
  const strikes: HeardStrike[] = []
  const lost: string[] = []
  const logs: string[] = []
  const mic = createMicListener(
    (s) => strikes.push(s),
    (reason) => lost.push(reason),
    { createWorker: () => worker, capture, log: (m) => logs.push(m), now: () => 1234 },
  )
  return {
    worker,
    port,
    mic,
    strikes,
    lost,
    logs,
    closed: () => closed,
    woken: () => woken,
    loseCapture: () => captureLost?.(),
  }
}

const strike: ListenerResponse = { type: 'strike', time: 1000, odds: new Float32Array(88), more: false }

describe('microphoneSupported', () => {
  const fn = () => {}
  const full = {
    isSecureContext: true,
    navigator: { mediaDevices: { getUserMedia: fn } },
    AudioContext: fn,
    AudioWorkletNode: fn,
  }
  it('needs a secure context, getUserMedia, AudioContext and AudioWorkletNode', () => {
    expect(microphoneSupported(full as never)).toBe(true)
    expect(microphoneSupported({ ...full, isSecureContext: false } as never)).toBe(false)
    expect(microphoneSupported({ ...full, navigator: {} } as never)).toBe(false)
    expect(microphoneSupported({ ...full, AudioWorkletNode: undefined } as never)).toBe(false)
    expect(microphoneSupported({ ...full, AudioContext: undefined } as never)).toBe(false)
  })
})

describe('createMicListener', () => {
  it('opens the capture and relays samples and strikes', async () => {
    const { worker, port, mic, strikes, closed, woken } = setup()
    await mic.start()
    expect(port.onmessage).not.toBeNull()
    const samples = new Float32Array(512)
    port.onmessage!({ data: { samples, sampleRate: 48000 } })
    expect(worker.posted).toEqual([{ type: 'samples', samples, sampleRate: 48000, time: 1234 }])
    expect(worker.transfers[0]).toEqual([samples.buffer])
    worker.onmessage!({ data: strike })
    expect(strikes).toEqual([strike])
    mic.pause()
    expect(woken()).toBe(0)
    mic.resume()
    // Start is a user gesture: a context the system suspended is asked back there.
    expect(woken()).toBe(1)
    expect(worker.posted.slice(1)).toEqual([{ type: 'pause' }, { type: 'resume' }])
    expect(closed()).toBe(0)
    mic.dispose()
    expect(closed()).toBe(1)
    expect(worker.terminated).toBe(true)
    mic.pause()
    worker.onmessage!({ data: strike })
    expect(worker.posted.length).toBe(3)
    expect(strikes.length).toBe(1)
    mic.dispose()
    expect(closed()).toBe(1)
  })

  it('rejects start with the capture reason and leaves nothing open', async () => {
    const { worker, mic, closed, lost } = setup(new Error('Microphone access was not allowed.'))
    await expect(mic.start()).rejects.toThrow('Microphone access was not allowed.')
    expect(worker.terminated).toBe(true)
    expect(closed()).toBe(0)
    expect(lost).toEqual([])
  })

  it('reports a capture that ends by itself once, with what to do', async () => {
    const { mic, lost, loseCapture } = setup()
    await mic.start()
    loseCapture()
    loseCapture()
    expect(lost).toEqual([MIC_LOST])
    mic.dispose()
    loseCapture()
    expect(lost.length).toBe(1)
  })

  it('logs a failing worker and gives up instead of reporting strikes', async () => {
    const { worker, mic, strikes, lost, logs } = setup()
    await mic.start()
    worker.onmessage!({ data: { type: 'error', message: 'boom in the listener' } })
    worker.onmessage!({ data: { type: 'error', message: 'boom in the listener' } })
    worker.onmessage!({ data: strike })
    worker.onerror!({ message: 'boom' })
    expect(strikes).toEqual([])
    expect(lost).toEqual([MIC_FAILED])
    expect(logs).toEqual(['Microphone listener: boom in the listener', 'Microphone listener worker failed: boom'])
  })
})
