"""Virtual pianos for training the listener: a bank of single notes at 16 kHz.

Every piano is drawn at random (tuning, inharmonicity, strike point, brightness, decay, body), so
the network meets hundreds of timbres and never one it can memorize; a few more are the app's own
sampled grand (public/samples/salamander, CC BY) behind random filters. No recording of a person
and no third-party data set is used.

  python pianos.py <app root> <out dir> [number of synthetic pianos] [sampled variants]
"""
import json, subprocess, sys, os
from multiprocessing import Pool
import numpy as np
import scipy.signal as sg

SR = 16000
LAYERS = 3  # soft, medium, loud

def smooth_eq(rng, db):
    """Random body response: gain in dB over log-frequency, a few broad bumps."""
    c = rng.uniform(np.log2(60), np.log2(8000), 7); w = rng.uniform(.25, 1.2, 7); a = rng.normal(0, db, 7)
    return lambda f: sum(x * np.exp(-.5 * ((np.log2(np.maximum(f, 20)) - m) / s) ** 2) for x, m, s in zip(a, c, w))

class Piano:
    def __init__(self, seed):
        r = np.random.default_rng(seed)
        self.tune = r.normal(0, 8); self.stretch = r.uniform(0, 1.2); self.key = r.normal(0, r.uniform(.5, 5), 128)
        self.inharm = 2 ** r.uniform(-1, 1); self.strike = r.uniform(1 / 9.5, 1 / 6.5)
        self.tilt = r.uniform(.3, 2.0); self.bright = 2 ** r.uniform(-1, 1); self.partial = r.uniform(1, 5)
        self.decay = 2 ** r.uniform(-.9, .6); self.high = r.uniform(.08, .45); self.fast = r.uniform(3, 9)
        self.mix = r.uniform(.4, .9); self.eq = smooth_eq(r, r.uniform(1, 6)); self.beat = r.uniform(0, .6)
        self.hp = r.uniform(35, 160); self.click = 10 ** (r.uniform(-45, -22) / 20); self.seed = seed

    def note(self, midi, layer):
        r = np.random.default_rng((self.seed, midi, layer)); m = midi
        cents = self.tune + self.key[m] + self.stretch * ((m - 62) / 46) ** 3 * 25
        f0 = 440 * 2 ** ((m - 69 + cents / 100) / 12)
        B = self.inharm * (np.exp(-8.47e-2 * m - 5.82) + np.exp(9.26e-2 * m - 13.64))
        h = np.arange(1, 49); f = h * f0 * np.sqrt(1 + B * h * h); ok = f < 7700; h, f = h[ok], f[ok]
        if not len(h): h, f = np.array([1]), np.array([f0])
        loud = layer / (LAYERS - 1)
        fc = self.bright * (700 + 2600 * loud) * 2 ** ((m - 60) / 30)
        db = 20 * np.log10(np.abs(np.sin(np.pi * h * self.strike)) + .08) - 20 * self.tilt * np.log10(h) * (1.15 - .4 * loud)
        db = db - 8 * (f / fc) ** .8 + self.eq(f) + r.normal(0, self.partial, len(h)) - 12 * np.log2(1 + (self.hp / f) ** 2)
        a = 10 ** (db / 20)
        t60 = self.decay * 13 * 2 ** (-(m - 21) / 17) / (1 + self.high * (h - 1))
        dur = float(np.clip(1.1 * t60[0], .35, 4.5)); n = int(dur * SR); t = np.arange(n) / SR
        tau = np.maximum(t60, .06)[:, None] / 6.9
        env = self.mix * np.exp(-t / (tau / self.fast)) + (1 - self.mix) * np.exp(-t / tau)
        ph = r.uniform(0, 2 * np.pi, len(h))[:, None]; d = r.uniform(.15, 1.6, len(h))[:, None]
        beat = 1 + self.beat * np.cos(2 * np.pi * d * t + r.uniform(0, 6.28, len(h))[:, None])
        y = (a[:, None] * env * beat * np.sin(2 * np.pi * f[:, None] * t + ph)).sum(0)
        k = max(8, int(SR * r.uniform(.001, .004 + .004 * (m < 45)))); y[:k] *= np.linspace(0, 1, k)
        q = int(.05 * SR); lo = min(6000, max(300, f0 * 1.5)); sos = sg.butter(2, [lo, 7000], 'bp', fs=SR, output='sos')
        burst = sg.sosfilt(sos, r.normal(0, 1, q)) * np.exp(-np.arange(q) / SR / r.uniform(.003, .012))
        y[:q] += self.click * (.4 + loud) * np.abs(y).max() * burst / (np.abs(burst).max() + 1e-9)
        e = int(.03 * SR); y[-e:] *= np.linspace(1, 0, e)
        return y / (np.abs(y).max() + 1e-9)

def synth(seed): 
    p = Piano(seed); return [(p.note(m, l)).astype(np.float32) for m in range(21, 109) for l in range(LAYERS)]

def load_samples(root):
    d = f'{root}/public/samples/salamander'; man = json.load(open(f'{d}/manifest.json')); out = {}
    for name, midi in man['samples'].items():
        raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', f"{d}/{name}.{man['extension']}", '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True, check=True).stdout
        x = np.frombuffer(raw, np.float32); pk = np.abs(x).max(); at = int(np.argmax(np.abs(x) > .03 * pk)); out[midi] = x[max(0, at - 16):] / pk
    return out

def sampled(args):
    seed, bank = args; r = np.random.default_rng(seed); eq = smooth_eq(r, r.uniform(1, 6)); tilt = r.uniform(-4, 1); cents = r.normal(0, 8); out = []
    for m in range(21, 109):
        root = min(bank, key=lambda k: abs(k - m)); s = bank[root][: int(5.2 * SR)]; rate = 2 ** ((m - root + cents / 100) / 12)
        x = np.interp(np.arange(0, len(s) - 2, rate), np.arange(len(s)), s)[: int(4.5 * SR)]
        X = np.fft.rfft(x, 2 * len(x)); f = np.fft.rfftfreq(2 * len(x), 1 / SR)
        for l in range(LAYERS):
            soft = (LAYERS - 1 - l) / (LAYERS - 1)
            g = eq(f) + (tilt - 5 * soft) * np.log2(np.maximum(f, 100) / 300)
            y = np.fft.irfft(X * 10 ** (np.clip(g, -45, 20) / 20))[: len(x)]; e = min(len(y), int(.05 * SR)); y[-e:] *= np.linspace(1, 0, e)
            out.append((y / (np.abs(y).max() + 1e-9)).astype(np.float32))
    return out

if __name__ == '__main__':
    root, out = sys.argv[1], sys.argv[2]; ns = int(sys.argv[3]) if len(sys.argv) > 3 else 24; nv = int(sys.argv[4]) if len(sys.argv) > 4 else 8
    os.environ['OMP_NUM_THREADS'] = '1'; samples = load_samples(root); flat = []; index = []; at = 0
    with Pool(5) as pool:
        for i, notes in enumerate([*pool.imap(synth, range(1000, 1000 + ns)), *pool.imap(sampled, [(s, samples) for s in range(5000, 5000 + nv)])]):
            for y in notes: index.append((at, len(y))); at += len(y); flat.append((y * 32000).astype(np.int16))
    np.save(f'{out}/bank.npy', np.concatenate(flat)); np.save(f'{out}/index.npy', np.array(index, np.int64).reshape(ns + nv, 88, LAYERS, 2))
    print('pianos', ns + nv, 'notes', len(index), 'MB', at * 2 // 1_000_000)
