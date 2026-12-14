import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { getMidiService } from '../../app/services'
import { Store } from '../../app/session/store'
import { settings } from '../../app/state'
import type { DuetSelection, ScoreModel } from '../../core/model/score'
import { toNumber } from '../../core/music/rational'
import { hasTempo } from '../../core/music/tempo'
import { loadBrowserAudio, type BrowserAudioModule } from '../../core/playback/lazy'
import type { Transport } from '../../core/playback/transport'
import { sharedAudioContext } from '../../core/playback/webaudio/context'
import { msg } from '../../i18n/messages'

type Piano = DuetSelection['piano']
type Output = ReturnType<BrowserAudioModule['createBrowserAudio']>
type Preview = { piano: Piano; state: 'loading' | 'playing' | 'paused' }

/** An on-device audition has its own cursor. It cannot change the practice
 * selection, send MIDI, save progress or create a graded attempt. */
export function useDuetPlayback(model: ScoreModel, occ: number, active: boolean, onStart?: () => void) {
  const follow = useMemo(() => new Store(toNumber(model.occurrences[occ]!.start)), [model])
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState(false)
  const output = useRef<Output | null>(null)
  const current = useRef<{ piano: Piano; transport: Transport } | null>(null)
  const generation = useRef(0)
  const frame = useRef(0)
  const dragging = useRef(false)
  const start = useRef(occ)
  const timed = hasTempo(model.tempo)

  function clear() {
    generation.current++
    cancelAnimationFrame(frame.current)
    current.current?.transport.dispose()
    current.current = null
  }

  function pause() {
    generation.current++
    cancelAnimationFrame(frame.current)
    const player = current.current
    player?.transport.pause()
    if (player) follow.set(player.transport.positionNow())
    setPreview(player ? { piano: player.piano, state: 'paused' } : null)
  }

  useLayoutEffect(() => {
    setPreview(null)
    setError(false)
    dragging.current = false
    if (!active) return
    const hide = () => {
      if (document.hidden) pause()
    }
    document.addEventListener('visibilitychange', hide)
    const unregister = getMidiService().registerSoundOwner(pause)
    return () => {
      unregister()
      document.removeEventListener('visibilitychange', hide)
      clear()
      output.current?.dispose()
      output.current = null
    }
  }, [active, follow])

  function track() {
    const player = current.current
    if (!player || player.transport.state !== 'playing') return
    follow.set(player.transport.positionNow())
    frame.current = requestAnimationFrame(track)
  }

  function seek(bar: number) {
    start.current = bar
    const position = model.occurrences[bar]!.start
    current.current?.transport.seek(position)
    follow.set(toNumber(position))
  }

  // While dragging, move the score without firing every downbeat under the finger.
  function beginDrag() {
    dragging.current = true
    cancelAnimationFrame(frame.current)
    current.current?.transport.pause()
  }
  function endDrag() {
    if (!dragging.current) return
    dragging.current = false
    if (preview?.state === 'playing' && current.current) {
      current.current.transport.play()
      track()
    }
  }

  async function toggle(piano: Piano) {
    if (!active || !timed) return
    if (preview?.piano === piano && preview.state !== 'paused') {
      pause()
      return
    }
    const resume = current.current?.piano === piano
    if (!resume) {
      clear()
      // Compare the same phrase when switching between the two Play buttons.
      seek(occ)
    }
    const request = ++generation.current
    const failed = () => {
      clear()
      setPreview(null)
      setError(true)
    }
    setError(false)
    try {
      // The audio context has to start within the tap on iOS, before any async import.
      const context = sharedAudioContext()
      onStart?.()
      if (!resume) {
        setPreview({ piano, state: 'loading' })
        const [audio, { createTransport }, { buildPerformance, passageRange }] = await Promise.all([
          loadBrowserAudio(),
          import('../../core/playback/transport'),
          import('../../core/playback/performance'),
          context.state === 'running' ? undefined : context.resume(),
        ])
        if (generation.current !== request) return
        const clock = () => performance.now()
        output.current ??= audio.createBrowserAudio({ clock, volume: settings.peek().sound.browserVolume })
        const solo = { ...model, duet: { piano, partner: false } }
        const transport = createTransport({
          clock,
          backend: output.current,
          tempo: solo.tempo,
          multiplier: 1,
          gates: null,
          range: passageRange(solo, null),
          events: buildPerformance(solo, { hands: 'none', sendPedals: true }),
          onRangeEnd: () => {
            clear()
            setPreview(null)
            follow.set(toNumber(model.totalDuration))
          },
          onInterrupted: failed,
        })
        current.current = { piano, transport }
        transport.seek(model.occurrences[start.current]!.start)
      }
      if (generation.current !== request) return
      setPreview({ piano, state: 'playing' })
      if (!dragging.current) {
        current.current!.transport.play()
        track()
      }
    } catch {
      if (generation.current === request) failed()
    }
  }

  return {
    follow,
    preview,
    toggle,
    seek,
    beginDrag,
    endDrag,
    timed,
    notice: error ? msg('Browser sound could not be loaded.') : !timed ? msg('Set a practice tempo to listen.') : null,
  }
}
