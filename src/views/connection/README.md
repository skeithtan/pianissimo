# views/connection — the piano setup

Spec: "Main user journey" step 3, "MIDI input, output, and pedal controls", "Delivery and
device compatibility", the hardware test protocol (private docs). It is the **Piano section of
Settings → Piano and sound** (U143; the view underneath Settings stays mounted). The connection
chip in the app bar and the Practice header opens it (`openConnection()`); `#/connection`
deep-links to it over the Library. `ConnectionView` is a lazy chunk (`overlayScreens` in
`app/views.ts`), fetched on first use and mounted only while that tab is shown, so its MIDI
monitor runs only then. All MIDI state comes from `app/services.ts`
(`getMidiService()`); nothing here owns the adapter.

## Layout

The steps as cards, nothing before them (U226): no introduction, remembered route, checklist or
Connection type selector (U55). A connected piano's step says only "Remembered on this device.", without a pill. DECISIONS C11 still applies:
access and input are one step, playback / echo / options are one step, and the
hint pedal is the third. One column, with **Live input** right after the Input step. Every step works on its own; status is
an icon/ring plus text (never color alone). Theme tokens only (test-checked), so light, dark
and `data-theme` all follow; mini-keyboard keys stay `--paper`/`--ink`.

| Step | File | What it does |
| --- | --- | --- |
| 1 Your piano | `PianoStep.tsx` | Until granted: MIDI access — unsupported (MIDIWeb on iPad / Chrome on a computer), prompt (explicit Allow button), denied (how to re-allow, Try again), error. Then: input radio cards, a Remembered tag on one that is not chosen, "remembered piano not connected", disconnected warning. Pairing guide: USB, 5-pin wiring, BLE paired by OS/MIDIWeb, BT audio insufficient. |
| Live input | `LivePanel.tsx`, `MiniKeyboard.tsx`, `Meter.tsx`, `liveMonitor.ts` | 88-key strip (held = fill by velocity + dot, sustained = dashed), Note on/off/pedal counters with Reset (fidelity checks), a meter per controller seen (value, range, continuous vs on/off, threshold), last 12 events. Re-render ≤ once per frame; new pedal controllers → `pedal.observedControllers` from the frame. |
| 2 Playback to the piano | `PlaybackStep.tsx` | Output radio cards + "No output", receive channel 1–16, **Play test notes** = the echo probe (`playTestNotes` in `testNotes.ts`, shared with Practice's first one-hand Start, U149: `runEchoTest` on the app channel) → "Did the piano itself play three short notes?" Yes/No → `route.outputVerified`; the probe's verdict none / echo detected / inconclusive (kept previous) → `route.echo` (`echoSetting`), stored only when the piano input was connected during the test. No → channel / cable direction / port-is-not-proof guidance; echo detected → what it disables and how to fix it; echo unchecked → play again with the input connected. Browser sound is a separate explicit choice (Sound, below in Settings, which also has the accompaniment level). With an output: "Send score pedals in one-hand practice" (default off), Stop sound (`service.stopSound()`). Without MIDI access, only the title, a line and the status (U206). |
| 3 Hint pedal | `HintPedalStep.tsx`, `hintPedalFlow.ts` | Listen → detect (middle pedal preferred, also when pressed after another) → test press (one trigger per press; counter shows holding never retriggers) → Save → `pedal.hintPedal`. Missing middle pedal and sustain-pedal cautions. With a pedal: sound caveat, action Note names / Show keys (set only here), advanced inversion + threshold (needs a new test). |

Pure helpers: `status.ts` (step statuses), `format.ts` (event rows, pedal names); `testkit.ts` (manual clock for the test notes' listening window).

## Behavior notes

- Opening the view reads the permission without prompting; if it is already `granted` the
  view connects at once (no prompt can appear), otherwise it waits for **Allow MIDI access**.
- MIDI input reaches only `LiveMonitor.handle` (O(1)) and, while active, the hint-pedal flow;
  both re-render through `requestAnimationFrame`.
- `route.connection` is legacy descriptive metadata, retained in stored settings and backups
  for compatibility. It is no longer edited or displayed. MIDI routing uses actual port IDs
  and names, with playback configured by output channel and echo status.

## Verification and remaining checks

Every row above is implemented and covered by happy-dom or unit tests.

- Visual review covers light/dark desktop and narrow layouts, including the simplified setup.
- 🔒 Real-hardware checks (hardware test protocol §1–2): which CCs/ranges pianos send, BLE ids,
  audible test note, echo on real routes.
- The pairing / denied texts are generic for MIDIWeb (its exact settings UI is unverified).

Tests: `ConnectionView.test.tsx`, `PlaybackStep.test.tsx`, `liveMonitor.test.ts`,
`hintPedalFlow.test.ts`, `status.test.ts`. Run `npx vitest run src/views/connection`.
