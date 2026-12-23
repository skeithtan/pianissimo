# core/hearing — which piano keys were just struck

The microphone's side of Follow (DECISIONS P15, P43): samples in, strikes out. It knows nothing of the
score; `core/tracking` decides where the player is. Pure and worker-safe: no DOM, no Web Audio, no
dependency, no runtime for neural networks.

```
samples ─► Resampler ─► Ear ─────────────► Strikes ─────────► { time, odds[88], more }
           (16 kHz)     88 log-odds/20 ms   attacks, chords    (protocol.ts, workerHandler.ts)
```

- **`Ear`** (`ear.ts`) is a network of 22,225 numbers (`weights.ts`, half precision, 60 kB of text): levels on a
  logarithmic frequency axis → three small convolutions → for every key the values at its first harmonics,
  through weights all keys share → a little memory in time and a look at the neighboring keys and octaves →
  one number per key: the log-odds that it was struck about 50 ms ago (`LAG`). It hears attacks, not notes that
  ring on. 20 ms of sound take it about 1 ms in WebKit on an M1.
- **`Strikes`** (`strikes.ts`) turns those into moments. A strike is reported in the first frame it is heard in
  and again (`more`) while the rest of its chord arrives, so nothing waits for a chord to be complete. The odds
  are evidence for every key, not a decision: the tracker weighs them.
- **`createListenerHandler`** (`workerHandler.ts`) is the worker's logic, bound by `workers/listener.worker.ts` and
  spoken to by `app/audio/micListener.ts`. Times are the sender's clock.

## The weights

`scripts/follow-lab` makes them and is the only way to change them:

```bash
python pianos.py <app root> <data>            # 32 pianos: 24 synthesized, 8 from the app's own samples (CC BY)
python train.py <data> <listener.pt> <minutes> # endless practice-like sound, drawn at random (mix.py, crowd.py)
python hear.py <recording.wav> <path.json> <bars.json> <listener.pt>  # how well it hears a real recording
python export.py <listener.pt> <app root>      # weights.ts, and tests/fixtures/ear-check.json for ear.test.ts
```

It has only ever trained on that made-up sound; nearly half of it has a crowd behind the piano (talkers, chimes,
wheels, steps in a hall), from hardly there to louder than the music, and some of it only the crowd, before,
after or without a player. A real recording measures it, and is never trained on. Nobody else's weights are used,
to run or to train (DECISIONS P36).

## Tests

`ear.test.ts` holds the TypeScript network to the original one, number by number, and hears synthesized chords.
`recording.test.ts` plays a minute of the private recording through the app's chain (skipped when absent).
