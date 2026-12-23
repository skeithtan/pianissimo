"""A crowded hall for the listener's training: made-up talkers, many at once, with the hall's echo, chimes,
beeps, suitcase wheels, steps and dishes. Everything is synthesized here: no recording, no voice of anyone."""
import numpy as np
import scipy.signal as sg

SR = 16000
#           F1   F2    F3
VOWELS = [(300, 2300, 3000), (400, 2000, 2550), (550, 1800, 2500), (700, 1700, 2450), (750, 1200, 2500), (570, 850, 2400),
          (450, 1000, 2300), (330, 850, 2250), (480, 1450, 2450), (300, 1750, 2200), (620, 1250, 2600)]

def rms(x): return np.sqrt(np.mean(x ** 2) + 1e-12)

def talker(r, sec):
    """One made-up voice: gliding harmonics under three moving formants, hisses and pops between them, pauses."""
    n = int(sec * SR); C = 100; T = int(sec * C) + 2; size = r.uniform(.85, 1.3); base = 2 ** r.uniform(6.45, 8.1)
    f0 = np.zeros(T); amp = np.zeros(T); F = np.zeros((T, 3)); hiss = np.zeros(T); hz = np.full(T, 4000.); t = 0; tune = 0.
    while t < T:
        if r.random() < .14: t += int(r.exponential(45)); tune = r.uniform(0, .35); continue        # breath, then a new phrase
        d = int(r.uniform(6, 24)); c = int(r.uniform(2, 9)); v = np.array(VOWELS[r.integers(len(VOWELS))]) * size; a = 10 ** (r.uniform(-9, 0) / 20)
        e = min(T, t + c); k = r.random()
        if k < .4: hiss[t:e] = a * r.uniform(.05, .5); hz[t:e] = r.uniform(1800, 6500)
        elif k < .7: hiss[max(t, e - 2):e] = a * r.uniform(.2, .9); hz[t:e] = r.uniform(700, 5000)
        else: amp[t:e] = a * r.uniform(.1, .5)
        F[t:e] = v; f0[t:e] = tune; t = e; e = min(T, t + d); amp[t:e] = a; F[t:e] = v; tune = tune * .8 + r.normal(0, .1) - .02; f0[t:e] = tune; t = e
    sm = lambda x, w: np.convolve(x, np.hanning(w + 2)[1:-1] / np.hanning(w + 2)[1:-1].sum(), 'same')
    f0 = base * 2 ** (sm(f0, 13) + r.normal(0, .004, T)); amp = sm(amp, 5); F = np.stack([sm(np.where(F[:, i] > 0, F[:, i], VOWELS[8][i]), 9) for i in range(3)], 1)
    at = np.arange(n) / SR * C; ct = np.arange(T); ph = 2 * np.pi * np.cumsum(np.interp(at, ct, f0)) / SR; y = np.zeros(n); tilt = r.uniform(.7, 1.5)
    for h in range(1, int(min(48, 5200 / base)) + 1):
        f = h * f0; g = sum(w / (1 + ((f - F[:, i]) / b) ** 2) for i, (w, b) in enumerate(((1, 90), (.6, 120), (.3, 180)))) + .02
        y += np.interp(at, ct, amp * g * h ** -tilt * (f < 7000)) * np.sin(h * ph)
    z = r.normal(0, 1, n); q = np.zeros(n)                          # hisses, in four bands
    for lo, hi in ((600, 1500), (1500, 3000), (3000, 5000), (5000, 7600)):
        q += sg.sosfilt(sg.butter(2, [lo, hi], 'bp', fs=SR, output='sos'), z) * np.interp(at, ct, hiss * ((hz >= lo) & (hz < hi)))
    y = y / (rms(y) + 1e-9) + q * r.uniform(.5, 2.); return (y / rms(y)).astype(np.float32)

class Crowd:
    def __init__(self, r, talkers=40, halls=18, sec=9):
        self.n = int(sec * SR); v = [talker(r, sec) for _ in range(talkers)]; self.halls = []
        for _ in range(halls):
            m = int(2 ** r.uniform(0, 5.2)); near = np.zeros(self.n, np.float32); far = np.zeros(self.n, np.float32)
            for _ in range(m):
                x = np.roll(v[r.integers(talkers)], r.integers(self.n)); s = r.choice([.89, .94, 1, 1.06, 1.12]); x = x if s == 1 else np.interp(np.arange(self.n) * s % self.n, np.arange(self.n), x).astype(np.float32)
                a = 10 ** (r.uniform(-16, 4) / 20)
                if r.random() < .25: near += a * x
                else: far += a * x
            rt = r.uniform(.4, 3.2); k = int(min(1.6, rt) * SR); h = r.normal(0, 1, k) * np.exp(-6.9 * np.arange(k) / SR / rt); h = sg.sosfilt(sg.butter(1, r.uniform(1200, 5000), fs=SR, output='sos'), h); h /= np.sqrt((h ** 2).sum()); h[0] = r.uniform(0, 1.)
            y = near + sg.oaconvolve(np.tile(far + .5 * near, 2), h.astype(np.float32))[self.n:2 * self.n]; self.halls.append((y / rms(y)).astype(np.float32))
        self.talkers = v

    def take(self, r, n):
        """`n` samples of a hall, about as loud as 1 on average."""
        h = self.halls[r.integers(len(self.halls))]; i = r.integers(self.n); y = np.take(h, np.arange(i, i + n), mode='wrap').copy(); t = np.arange(n) / SR
        if r.random() < .3: y = np.interp(np.arange(n) * r.uniform(.85, 1.), np.arange(n), y)
        if r.random() < .5: y = sg.lfilter([1, r.uniform(-.8, .5)], [1], y); y /= rms(y)
        if r.random() < .2:                                         # a loudspeaker or somebody close by
            v = np.take(self.talkers[r.integers(len(self.talkers))], np.arange(i, i + n), mode='wrap'); y = y + v * np.interp(t, np.sort(r.uniform(0, t[-1], 4)), [0, 1, 1, 0]) * 10 ** (r.uniform(-6, 6) / 20)
        if r.random() < .22:                                        # chimes: the notes that nobody played
            f = 2 ** r.uniform(8.2, 10.6); at = r.uniform(0, t[-1]); a = 10 ** (r.uniform(-12, 8) / 20); step = r.uniform(.15, .7); har = r.dirichlet(np.ones(4)) + [1, 0, 0, 0]
            for _ in range(r.integers(1, 5)):
                q = t - at; on = q > 0; y[on] += a * sum(w * np.sin(2 * np.pi * f * (j + 1) * q[on]) for j, w in enumerate(har)) * np.exp(-q[on] / r.uniform(.08, .9)) * np.minimum(1, q[on] / .004); f *= 2 ** (r.integers(-7, 8) / 12); at += step
        if r.random() < .12:                                        # beeps
            f = r.uniform(700, 3200); p = r.uniform(.2, .8); d = r.uniform(.05, .15); y += 10 ** (r.uniform(-14, 4) / 20) * np.sin(2 * np.pi * f * t) * (((t + r.uniform(0, p)) % p) < d)
        if r.random() < .2:                                         # wheels on tiles
            z = sg.sosfilt(sg.butter(2, [r.uniform(60, 150), r.uniform(600, 2500)], 'bp', fs=SR, output='sos'), r.normal(0, 1, n)); w = 2 * np.pi * r.uniform(6, 18); m = r.uniform(0, t[-1]); y += z / rms(z) * (1 + .8 * np.sin(w * t)) * np.exp(-((t - m) / r.uniform(.6, 3)) ** 2) * 10 ** (r.uniform(-10, 6) / 20)
        for kind in (0, 1):                                         # steps; cups and trays
            if r.random() < .25:
                at = r.uniform(0, 1.); a = 10 ** (r.uniform(-6, 12) / 20); md = 2 ** (r.uniform(6, 8.6, 4) if kind == 0 else r.uniform(10.6, 12.8, 5)); td = r.uniform(.006, .04) if kind == 0 else r.uniform(.02, .2)
                while at < t[-1]:
                    j = int(at * SR); q = t[: min(n - j, 6400)]; y[j:j + len(q)] += a * r.uniform(.3, 1) * (sum(np.sin(2 * np.pi * f * q + r.uniform(0, 6)) for f in md) / 2 + (r.normal(0, .6, len(q)) if kind == 0 else 0)) * np.exp(-q / td); at += r.normal(.52, .02) if kind == 0 else r.exponential(.8) + .05
        if r.random() < .5:                                         # air conditioning, far engines
            N = np.fft.rfft(r.normal(0, 1, n)); N *= np.maximum(np.fft.rfftfreq(n, 1 / SR), 25) ** -r.uniform(.8, 1.6); z = np.fft.irfft(N, n); y += z / rms(z) * 10 ** (r.uniform(-14, 3) / 20)
        return y.astype(np.float32)

if __name__ == '__main__':
    import sys, time, scipy.io.wavfile as wf
    r = np.random.default_rng(3); t = time.time(); c = Crowd(r); print('made in', round(time.time() - t, 1), 's'); t = time.time(); y = np.concatenate([c.take(r, SR * 4) for _ in range(12)]); print('ms per 4 s', round((time.time() - t) / 12 * 1000, 1), 'finite', np.isfinite(y).all(), 'rms', rms(y))
    if len(sys.argv) > 1: wf.write(sys.argv[1], SR, (y / np.abs(y).max() * 32000).astype(np.int16))
