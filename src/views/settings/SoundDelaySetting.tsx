/**
 * Keep time's sound delay (DECISIONS P45): tap any key along with the clicks, and Keep time expects
 * every press that much later. The clicks go where the metronome goes, so they carry its delay.
 */
import { useEffect, useRef, useState } from 'preact/hooks'
import { getFeatures } from '../../app/features'
import { getMidiService } from '../../app/services'
import { connectionStatus, settings, updateSettings } from '../../app/state'
import { loadWebAudioMetronome } from '../../core/playback/lazy'
import { DELAY_CLICKS, delayClicks, delayEnd, measureSoundDelay } from '../../core/playback/soundDelay'
import { metronomeAudioOutput } from '../../core/playback/webaudio/metronomeOutput'
import { decimal, msg } from '../../i18n/messages'
import { ChangedWords } from '../../ui/Changed'
import { Button } from '../../ui/controls'
import { Help, Setting } from './parts'

/** From the tap on Measure to the first click. */
const LEAD_MS = 800

type Phase = 'idle' | 'running' | 'few' | 'uneven' | 'failed'

const PROBLEM: Partial<Record<Phase, string>> = {
  few: 'Too few taps. Tap one key with every click.',
  uneven: 'The taps were too uneven to measure. Try again.',
  failed: 'The clicks could not play.',
}

export function SoundDelaySetting() {
  const { delayMs } = settings.value.rhythm
  const { outputId, volume } = settings.value.metronome
  const connected = connectionStatus.value.state === 'connected'
  const [phase, setPhase] = useState<Phase>('idle')
  const [taps, setTaps] = useState(0)
  /** Ends the measurement in progress: its clicks, its timer and its ear on the piano. */
  const stop = useRef<(() => void) | null>(null)
  /** The delay on screen is one just measured. */
  const measured = useRef(false)

  const end = (next: Phase) => {
    stop.current?.()
    stop.current = null
    setPhase(next)
  }
  useEffect(() => () => stop.current?.(), [])
  useEffect(() => {
    if (!connected && stop.current) end('idle')
  }, [connected])

  async function measure(): Promise<void> {
    let ended = false
    let release = () => {}
    stop.current = () => {
      ended = true
      release()
    }
    setTaps(0)
    setPhase('running')
    try {
      const [{ context }, { WebAudioMetronome }] = await Promise.all([
        metronomeAudioOutput(outputId),
        loadWebAudioMetronome(),
      ])
      // A context still starting up would play the first clicks late.
      if (context.state === 'suspended') await context.resume()
      if (ended) return
      const clock = () => performance.now()
      const metronome = new WebAudioMetronome({ context, clock, volume })
      const start = clock() + LEAD_MS
      const pressed: number[] = []
      const unsubscribe = getMidiService().adapter.subscribe((ev) => {
        if (ev.kind !== 'noteon' || ev.velocity === 0) return
        pressed.push(ev.time)
        setTaps(pressed.length)
      })
      const timer = setTimeout(
        () => {
          const result = measureSoundDelay(start, pressed)
          measured.current = result.kind === 'measured'
          if (result.kind === 'measured') updateSettings({ rhythm: { delayMs: result.delayMs } })
          end(result.kind === 'measured' ? 'idle' : result.kind)
        },
        delayEnd(start) - clock(),
      )
      release = () => {
        clearTimeout(timer)
        unsubscribe()
        metronome.cancel(clock())
      }
      delayClicks(start).forEach((time, i) => metronome.click(time, i % 4 === 0))
    } catch {
      if (!ended) end('failed')
    }
  }

  if (!getFeatures().features.webAudio.supported) return null
  const running = phase === 'running'
  const problem = PROBLEM[phase]
  return (
    <>
      <Setting
        label={msg('Sound delay')}
        description={msg(
          'Clicks can reach you late, above all through Bluetooth. Measure the delay, and Keep time allows for it.',
        )}
      >
        {running ? (
          <Button onClick={() => end('idle')}>{msg('Cancel')}</Button>
        ) : (
          <Button disabled={!connected || volume === 0} onClick={() => void measure()}>
            {delayMs === 0 ? msg('Measure the delay') : msg('Measure again')}
          </Button>
        )}
      </Setting>
      <div role="status">
        {running ? (
          <Help>
            {msg('Tap any key with every click, to the last one.')}{' '}
            <span aria-hidden="true">
              {Math.min(taps, DELAY_CLICKS)}/{DELAY_CLICKS}
            </span>
          </Help>
        ) : problem ? (
          <Help>{msg(problem)}</Help>
        ) : !connected ? (
          <Help>{msg('Connect your piano to measure the sound delay.')}</Help>
        ) : volume === 0 ? (
          <Help>{msg('Turn the metronome volume up to measure the sound delay.')}</Help>
        ) : null}
      </div>
      {delayMs !== 0 && !running ? (
        <Setting
          label={
            <ChangedWords
              text={(ms) => msg('Keep time allows for {0} ms.', ms)}
              values={[decimal(delayMs)]}
              appear={measured.current}
            />
          }
          description={msg('Measure again when you change speakers or headphones.')}
        >
          <Button icon="restart" onClick={() => updateSettings({ rhythm: { delayMs: 0 } })}>
            {msg('Reset')}
          </Button>
        </Setting>
      ) : null}
    </>
  )
}
