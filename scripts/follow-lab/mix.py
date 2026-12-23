"""Endless practice-like piano audio at 16 kHz with exact labels, drawn at random.

A segment is music (an excerpt of a public-domain score, transposed and at any speed, or random
figures) on one virtual piano, with key thumps, pedal, a room, a microphone, noise, sometimes
talking, and nearly half the time a crowd (`crowd.py`), from hardly there to louder than the piano. Labels: for every 20 ms frame and key, whether the key was struck 40-80 ms before the
frame's end (`HOP`, `DELAY`)."""
import json
import numpy as np
import scipy.signal as sg
from crowd import Crowd, rms

SR = 16000; HOP = 320; DELAY = .04; KEYS = 88

class Mixer:
    def __init__(self, data, seconds, seed, skip=()):
        self.bank = np.load(f'{data}/bank.npy', mmap_mode='r'); self.index = np.load(f'{data}/index.npy')
        self.scores = [np.array([n[:3] for n in s['notes']]) for k, s in json.load(open(f'{data}/scores.json')).items() if k not in skip]
        self.n = int(seconds * SR) // HOP * HOP; self.sec = self.n / SR; self.r = np.random.default_rng(seed); self.rirs = [self.rir() for _ in range(48)]; self.crowd = Crowd(self.r)

    def rir(self):
        r = self.r; rt = r.uniform(.15, 1.1); n = int(min(.8, rt) * SR); t = np.arange(n) / SR
        h = r.normal(0, 1, n) * np.exp(-6.9 * t / rt); d = int(r.uniform(.002, .02) * SR); h[:d] = 0
        lp = sg.butter(1, r.uniform(1500, 7000), fs=SR, output='sos'); h = sg.sosfilt(lp, h); h /= np.sqrt((h ** 2).sum()) + 1e-9
        for _ in range(r.integers(1, 6)): h[r.integers(1, max(2, int(.03 * SR)))] += r.normal(0, .4)
        h *= 10 ** (r.uniform(-22, 1) / 20); h[0] = 1; return h.astype(np.float32)

    def music(self):
        r = self.r
        if r.random() < .5:
            s = self.scores[r.integers(len(self.scores))]; f = 2 ** r.uniform(-.9, 1.3); a = s[r.integers(len(s)), 0:3][1]; tr = r.integers(-8, 9)
            q = s[(s[:, 1] >= a - .01) & (s[:, 1] < a + self.sec / f)]; out = []; shift = r.uniform(0, .5); last = None
            for m, b, e in q:
                if last is not None and b > last + 1e-6 and r.random() < .06: shift += r.exponential(.5)
                last = b; t = (b - a) * f + shift + abs(r.normal(0, .009)); out.append((int(m + tr), t, t + max(.05, (e - b) * f * r.uniform(.6, 1.05))))
        else:
            out = []; t = r.uniform(0, .6); root = r.integers(0, 12); scale = np.array([0, 2, 4, 5, 7, 9, 11]) if r.random() < .5 else np.array([0, 2, 3, 5, 7, 8, 10])
            pool = np.array([k for k in range(21, 109) if (k - root) % 12 in scale]); c = r.uniform(35, 90); ioi = 2 ** r.uniform(-3.6, .2); prev = []
            while t < self.sec:
                c = np.clip(c + r.normal(0, 4), 28, 100); n = r.choice([1, 1, 1, 2, 2, 3, 4, 5]); near = pool[np.abs(pool - c) < r.choice([7, 12, 19, 30])]
                ks = r.choice(near, min(n, len(near)), replace=False) if len(near) else [int(c)]
                if prev and r.random() < .15: ks = prev
                if r.random() < .1: ks = [int(np.clip(k + r.integers(-1, 2), 21, 108)) for k in ks]
                d = ioi * r.uniform(.4, 3)
                roll = r.uniform(0, .035)
                for k in ks: b = t + r.uniform(0, 1) * roll; out.append((int(k), b, b + d))
                prev = list(ks); t += ioi * 2 ** r.normal(0, .35)
                if r.random() < .03: t += r.exponential(1.); ioi = 2 ** r.uniform(-3.6, .2)
        return [x for x in out if 21 <= x[0] <= 108 and x[1] < self.sec - .02]

    def segment(self):
        r = self.r; n = self.n; y = np.zeros(n + SR, np.float32); notes = sorted(self.music(), key=lambda x: x[1]); T = n // HOP
        u = r.random(); alone = u < .1                  # nobody plays; or they stop
        if u < .24: stop = 0 if alone else r.uniform(.3, .9) * self.sec; notes = [(k, b, min(e, stop + .3)) for k, b, e in notes if b < stop]
        lab = np.zeros((T, KEYS), np.float32); snd = np.zeros((T, KEYS), np.float32); w = np.ones((T, KEYS), np.float32)
        p = r.integers(len(self.index)); thump = 10 ** (r.uniform(-50, -13) / 20) if r.random() < .6 else 10 ** (r.uniform(-20, -4) / 20); rng_db = r.uniform(3, 24); low = r.normal(0, 4)
        if notes and r.random() < .5:                   # pedal: notes ring to the next change
            ch = np.cumsum(r.uniform(.4, 4, 40)); notes = [(k, b, max(e, ch[np.searchsorted(ch, b)] if b < ch[-1] else e)) for k, b, e in notes]
        nxt = {}; ends = []
        for i in range(len(notes) - 1, -1, -1): k, b, e = notes[i]; ends.append(min(e, nxt.get(k, 1e9))); nxt[k] = b
        ends = ends[::-1]; rel = r.uniform(.02, .09); lev = -rng_db * r.random(len(notes)) ** 1.4; nt = r.integers(3, 7); tk = 2 ** r.uniform(5.2, 8.7, nt); td = 2 ** r.uniform(-6.4, -2.6, nt); ta = r.dirichlet(np.ones(nt)); jm = r.choice([.005, .03, .08])
        for (k, b, _), e, db in zip(notes, ends, lev):
            db = db + low * (k < 55); layer = 2 if db > -6 else 1 if db > -14 else 0
            at, ln = self.index[p, k - 21, layer]; s0 = int(b * SR); m = min(ln, n + SR - s0, int((e - b + rel * 7) * SR))
            if m <= 0: continue
            x = self.bank[at:at + m].astype(np.float32) / 32000; q = int((e - b) * SR)
            if q < m and k < 91: x[q:] *= np.exp(-np.arange(m - q) / SR / (rel * (1.6 if k < 45 else 1)))
            g = 10 ** (db / 20); y[s0:s0 + m] += g * x
            if thump > .004:
                q = min(5600, n + SR - s0); t = np.arange(q) / SR; jit = 2 ** r.normal(0, jm, nt)
                y[s0:s0 + q] += thump * 10 ** (r.normal(0, 4) / 20) * sum(a * np.sin(2 * np.pi * f * j * t + r.uniform(0, 6)) * np.exp(-t / d) for a, f, j, d in zip(ta, tk, jit, td)).astype(np.float32) * 2
                if r.random() < .3:                     # and once more as the key comes up
                    s1 = s0 + int(max(.05, e - b) * SR); q = min(2400, n + SR - s1)
                    if q > 0: t = t[:q]; y[s1:s1 + q] += thump * 10 ** (r.normal(-8, 5) / 20) * sum(a * np.sin(2 * np.pi * f * t + r.uniform(0, 6)) * np.exp(-t / d) for a, f, d in zip(ta, tk, td)).astype(np.float32)[:q]
            j = int(np.ceil((b + DELAY) * SR / HOP)) - 1; soft = db < -21
            for o in (0, 1):
                if 0 <= j + o < T: lab[j + o, k - 21] = 1; w[j + o, k - 21] = .3 if soft else 1
            for o in (-2, -1, 2):                       # the edges of an attack are nobody's fault
                if 0 <= j + o < T and lab[j + o, k - 21] == 0: w[j + o, k - 21] = .15
            snd[max(0, j):max(0, min(T, int(min(e, b + 1.5) * SR / HOP) + 1)), k - 21] = 1
        y = y[:n]; peak = np.abs(y).max() + 1e-6; y = y / peak if notes else y
        if r.random() < .8: y = sg.oaconvolve(y, self.rirs[r.integers(len(self.rirs))])[:n]
        if alone: y = y + self.crowd.take(r, n) * .1
        elif r.random() < .45: y = y + self.crowd.take(r, n) * rms(y) * 10 ** (-r.uniform(-4, 24) / 20)
        sos = [sg.butter(r.integers(1, 3), r.uniform(25, 260), 'hp', fs=SR, output='sos')]
        if r.random() < .5: sos.append(sg.butter(r.integers(1, 3), r.uniform(2800, 7500), 'lp', fs=SR, output='sos'))
        for _ in range(r.integers(0, 4)):
            f = 2 ** r.uniform(6.5, 12.7); gain = r.uniform(-9, 9); A = 10 ** (gain / 40); w0 = 2 * np.pi * f / SR; al = np.sin(w0) / 2 / r.uniform(.5, 3)
            b_ = np.array([1 + al * A, -2 * np.cos(w0), 1 - al * A]); a_ = np.array([1 + al / A, -2 * np.cos(w0), 1 - al / A]); sos.append(np.array([[*(b_ / a_[0]), *(a_ / a_[0])]]))
        y = sg.sosfilt(np.vstack(sos), y); y /= np.abs(y).max() + 1e-6
        if r.random() < .25: tau = r.uniform(.05, .8); c = np.exp(-1 / tau / SR); env = sg.lfilter([1 - c], [1, -c], np.abs(y)) + 10 ** (r.uniform(-50, -30) / 20); y = y / env ** r.uniform(.2, .8); y /= np.abs(y).max() + 1e-6
        if r.random() < .2: g = r.uniform(1, 4); y = np.tanh(g * y) / np.tanh(g)
        N = np.fft.rfft(r.normal(0, 1, n)); f = np.fft.rfftfreq(n, 1 / SR); N *= np.maximum(f, 20) ** (-r.uniform(0, 1.1)); z = np.fft.irfft(N, n); z /= z.std() + 1e-9
        y = y + z * 10 ** (r.uniform(-78, -34) / 20)
        if r.random() < .12: y = y + self.voice() * 10 ** (r.uniform(-34, -12) / 20)
        if r.random() < .25:                            # knocks that are no notes
            for _ in range(r.integers(1, 7)):
                i = r.integers(0, n - 3200); t = np.arange(3200) / SR
                y[i:i + 3200] += 10 ** (r.uniform(-34, 4) / 20) * (np.sin(2 * np.pi * r.uniform(50, 900) * t) * .6 + r.normal(0, .5, 3200)) * np.exp(-t / r.uniform(.004, .05))
        return (y * 10 ** (r.uniform(-36, 0) / 20)).astype(np.float32), lab, snd, w

    def voice(self):
        r = self.r; n = self.n; t = np.arange(n) / SR; k = int(self.sec * 5) + 2
        f0 = np.interp(t, np.linspace(0, self.sec, k), 2 ** (r.uniform(6.6, 8) + r.normal(0, .18, k))); ph = 2 * np.pi * np.cumsum(f0) / SR
        src = sum(np.sin(h * ph) / h ** .8 for h in range(1, 18)); env = np.interp(t, np.linspace(0, self.sec, k * 2), np.maximum(0, r.normal(.3, .5, k * 2)))
        for _ in range(3): b, a = sg.iirpeak(r.uniform(300, 3200), r.uniform(2, 6), fs=SR); src = src * .5 + sg.lfilter(b, a, src)
        v = src * env; return v / (np.abs(v).max() + 1e-9)

if __name__ == '__main__':
    import sys, time
    m = Mixer(sys.argv[1], 8, 1); t = time.time(); c = 0
    for _ in range(20): y, l, s, w = m.segment(); c += l.sum() / 2
    print('ms per 8 s segment', round((time.time() - t) * 50, 1), 'notes per segment', c / 20, 'peak', float(np.abs(y).max()))
