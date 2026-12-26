import { msg } from '../../i18n/messages'
/**
 * Step 1, the piano (spec "Delivery and device compatibility"; "MIDI input, output, and pedal
 * controls"): MIDI access through the browser's permission flow on an explicit button press
 * (unsupported browsers: MIDIWeb on iPad, Firefox or Chrome on a computer; how to re-allow a blocked
 * permission), then the piano input: list inputs separately, select one, live key and pedal
 * tests (the `LivePanel` beside or below this step), remember the route. Boot already asks for
 * access and picks a lone piano (DECISIONS C9), so this step is usually done on arrival; access
 * and input are one step because the second is the only thing to do once the first succeeds
 * (C11). Pairing is done by the system or browser, never by this site.
 */
import type { MidiService, MidiSnapshot } from '../../app/services'
import type { FeatureReport } from '../../app/features'
import { isSafari } from '../../app/pianoBrowsers'
import { settings } from '../../app/state'
import type { MidiRouteSettings } from '../../core/model/settings'
import { Button } from '../../ui/controls'
import { PianoBrowserLinks } from '../shared/PianoBrowserLinks'
import { Callout, Help, PortList, Step } from './parts'
import type { StepStatus } from './status'
import styles from './connection.module.css'

export function PianoStep({
  index,
  status,
  snap,
  service,
  features,
}: {
  index: number
  status: StepStatus
  snap: MidiSnapshot
  service: MidiService
  features: FeatureReport
}) {
  const route = settings.value.route
  const granted = snap.access === 'granted'
  const connected = granted && snap.input?.connected === true
  const request = () => void service.connect()
  return (
    <Step
      id="piano"
      index={index}
      title={msg('Your piano')}
      status={status}
      problem={snap.access === 'denied' || snap.access === 'error'}
      settled={connected}
      lead={
        connected
          ? msg('Remembered on this device.')
          : msg('Let Pianissimo hear your piano, and choose the port it sends its keys and pedals on.')
      }
    >
      {granted ? (
        <InputBody snap={snap} service={service} route={route} />
      ) : (
        <AccessBody snap={snap} features={features} onRequest={request} />
      )}
      {snap.access === 'denied' ? null : <PairingGuide />}
    </Step>
  )
}

function AccessBody({
  snap,
  features,
  onRequest,
}: {
  snap: MidiSnapshot
  features: FeatureReport
  onRequest: () => void
}) {
  switch (snap.access) {
    case 'unsupported':
      return (
        <Callout title={isSafari() ? msg('Safari cannot connect a piano') : msg('This browser cannot connect a piano')}>
          <p>{features.features.webMidi.explanation ?? msg(snap.message)}</p>
          <div class={`${styles.actions} ${styles.browserLinks}`}>
            <PianoBrowserLinks />
          </div>
        </Callout>
      )
    case 'denied':
      return (
        <Callout tone="danger" title={msg('MIDI access is blocked')} live plain>
          <AllowGuide />
          <div class={styles.actions}>
            <Button variant="primary" onClick={onRequest}>
              {msg('Try again')}
            </Button>
          </div>
        </Callout>
      )
    case 'error':
      return (
        <Callout tone="danger" title={msg('MIDI could not start')} live plain>
          <p>{msg(snap.message)}</p>
          <div class={styles.actions}>
            <Button variant="primary" onClick={onRequest}>
              {msg('Try again')}
            </Button>
          </div>
        </Callout>
      )
    case 'granted':
      return null
    case 'idle':
    case 'requesting': {
      const busy = snap.access === 'requesting'
      return (
        <>
          <Help>
            {snap.permission === 'denied'
              ? msg('The browser is set to block MIDI for this site. Allow it in the site settings, then try here.')
              : msg(
                  'Your browser will ask whether this site may use MIDI devices. Choose Allow. Pianissimo does not need system-exclusive messages.',
                )}
          </Help>
          <div class={styles.actions}>
            <Button variant="primary" icon="plug" onClick={onRequest} disabled={busy} aria-busy={busy}>
              {busy ? msg('Waiting for your answer…') : msg('Allow MIDI access')}
            </Button>
          </div>
        </>
      )
    }
  }
}

function InputBody({ snap, service, route }: { snap: MidiSnapshot; service: MidiService; route: MidiRouteSettings }) {
  const rememberedMissing =
    !snap.input && route.inputName !== null && !snap.inputs.some((p) => p.name === route.inputName)
  return (
    <>
      {snap.inputs.length === 0 && !snap.input ? (
        <Callout tone="info" title={msg('No MIDI input found')}>
          <p>
            {msg(
              'Check that the piano is on and its cable is connected, or pair it in the system’s Bluetooth MIDI settings. New devices appear here by themselves.',
            )}
          </p>
        </Callout>
      ) : (
        <PortList
          label={msg('MIDI inputs')}
          name="midi-input"
          ports={snap.inputs}
          selected={snap.input}
          rememberedName={route.inputName}
          onSelect={(id) => service.selectInput(id)}
        />
      )}
      {rememberedMissing ? (
        <Help>
          {msg('Your remembered piano,')} {route.inputName}
          {msg(', is not connected. Turn it on or plug it in: it is selected automatically when it appears.')}
        </Help>
      ) : null}
      {snap.input && !snap.input.connected ? (
        <Callout tone="warning" title={msg('{0} is disconnected', snap.input.name)} live>
          <p>
            {msg(
              'Reconnect the piano. It is picked up again automatically. Release all keys and pedals before practicing.',
            )}
          </p>
        </Callout>
      ) : null}
      {snap.input?.connected ? <Help>{msg('Play a few keys and each pedal. They light up below.')}</Help> : null}
    </>
  )
}

/** How to undo a blocked permission: three pictured steps, always open (U198). */
function AllowGuide() {
  return (
    <>
      <ol class={styles.allow}>
        <li>
          <svg viewBox="0 0 160 76" aria-hidden="true">
            <rect class={styles.allowBar} x="14" y="20" width="160" height="36" rx="18" />
            <circle class={styles.allowMark} cx="34" cy="38" r="14" />
            <path class={styles.allowStroke} d="M27 34h6M39 34h2M27 42h2M35 42h6" />
            <circle class={styles.allowStroke} cx="36" cy="34" r="2.6" />
            <circle class={styles.allowStroke} cx="32" cy="42" r="2.6" />
            <path class={styles.allowText} d="M60 38h62" />
          </svg>
          <p>{msg('Press the icon at the start of the address bar')}</p>
        </li>
        <li>
          <svg viewBox="0 0 160 76" aria-hidden="true">
            <path class={styles.allowText} d="M22 14h38M22 62h46" />
            <rect class={styles.allowBar} x="10" y="24" width="140" height="28" rx="14" />
            <path class={styles.allowText} data-strong d="M26 38h54" />
            <rect class={styles.allowMark} x="112" y="29" width="32" height="18" rx="9" />
            <circle class={styles.allowKnob} cx="135" cy="38" r="6.5" />
          </svg>
          <p>{msg('In Site settings, set “MIDI devices” to Allow')}</p>
        </li>
        <li>
          <svg viewBox="0 0 160 76" aria-hidden="true">
            <circle class={styles.allowMark} cx="80" cy="38" r="22" />
            <path class={styles.allowStroke} d="M89.5 35a10 10 0 1 0 .3 5.5M90 27.5v8h-8" />
          </svg>
          <p>{msg('Reload this page')}</p>
        </li>
      </ol>
      <p class={styles.allowOther}>{msg('In other browsers, look for MIDI in the settings for this site.')}</p>
    </>
  )
}

/** Connection guidance (spec "Delivery and device compatibility"; "MIDI input, output, and pedal controls"). */
function PairingGuide() {
  return (
    <details class={styles.details}>
      <summary>{msg('How to connect your piano')}</summary>
      <div class={styles.detailsBody}>
        <p>
          <strong>{msg('USB:')}</strong>{' '}
          {msg(
            'connect the piano’s USB (often “USB to Host”) port to this device. On iPad, use a USB-C or Lightning adapter.',
          )}
        </p>
        <p>
          <strong>{msg('Traditional 5-pin MIDI sockets:')}</strong>{' '}
          {msg(
            'use a USB MIDI interface. The piano’s MIDI Out goes to the interface’s MIDI In (so the app hears you), and the interface’s MIDI Out goes to the piano’s MIDI In (so the app can play the piano).',
          )}
        </p>
        <p>
          <strong>{msg('Bluetooth:')}</strong>{' '}
          {msg(
            'the piano must offer Bluetooth MIDI (Bluetooth LE MIDI). Pair it in the system’s or MIDIWeb’s own Bluetooth MIDI settings — this website never pairs devices. Bluetooth audio alone is not enough: it only carries sound, not notes.',
          )}
        </p>
      </div>
    </details>
  )
}
