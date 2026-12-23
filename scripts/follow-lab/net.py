"""The listener: 16 kHz sound in, for every 20 ms and key the log-odds that it was just struck.

`Ear.features` and `Ear.forward` are ported to TypeScript (src/core/hearing); keep them in step."""
import numpy as np
import torch, torch.nn as nn, torch.nn.functional as F

SR = 16000; HOP = 320; WIN = 2048; KEYS = 88; SEMIS = 99; BINS = SEMIS * 3
FALL = 1.                                               # dB a second at which the loudest sound is forgotten
HARMONICS = [-19, -12, 0, 12, 19, 24, 28, 31, 34, 36, 38, 40, 43]

def window():
    """Rises over three quarters of the frame, falls over the last: a new attack weighs in early."""
    up = WIN * 3 // 4; dn = WIN - up; i = np.arange(up); j = np.arange(dn)
    return np.concatenate([np.sin(np.pi / 2 * (i + .5) / up) ** 2, np.cos(np.pi / 2 * (j + .5) / dn) ** 2])

def filterbank():
    """Three triangles a semitone from A0 up, never narrower than the transform resolves."""
    fb = np.zeros((BINS, WIN // 2 + 1)); hz = np.arange(WIN // 2 + 1) * SR / WIN
    for b in range(BINS):
        c = 27.5 * 2 ** ((b - 1) / 36); lo = min(c * 2 ** (-1 / 36), c - SR / WIN); hi = max(c * 2 ** (1 / 36), c + SR / WIN)
        w = np.maximum(0, np.minimum((hz - lo) / (c - lo), (hi - hz) / (hi - c))); fb[b] = w / w.sum()
    return fb

class Ear(nn.Module):
    def __init__(self, a=12, b=16, c=24, d=64):
        super().__init__(); self.cfg = (a, b, c, d)
        self.register_buffer('win', torch.tensor(window(), dtype=torch.float32)); self.register_buffer('fb', torch.tensor(filterbank(), dtype=torch.float32))
        self.c1 = nn.Conv2d(1, a, (3, 5), bias=False); self.n1 = nn.BatchNorm2d(a)
        self.c2 = nn.Conv2d(a, b, (3, 3), bias=False); self.n2 = nn.BatchNorm2d(b)
        self.c3 = nn.Conv2d(b, c, (3, 3), stride=(1, 3), bias=False); self.n3 = nn.BatchNorm2d(c)
        self.key = nn.Conv2d(c * len(HARMONICS), d, 1, bias=False); self.n4 = nn.BatchNorm2d(d)
        self.t1 = nn.Conv2d(d, d, (5, 1), groups=d, bias=False); self.p1 = nn.Conv2d(d, d, 1, bias=False); self.n5 = nn.BatchNorm2d(d)
        self.k1 = nn.Conv2d(d, d, (1, 9), groups=d, bias=False, padding=(0, 4)); self.k2 = nn.Conv2d(d, d, (1, 5), groups=d, bias=False, dilation=(1, 12), padding=(0, 24))
        self.p2 = nn.Conv2d(d, d, 1, bias=False); self.n6 = nn.BatchNorm2d(d)
        self.t2 = nn.Conv2d(d, d, (5, 1), groups=d, bias=False, dilation=(3, 1)); self.p3 = nn.Conv2d(d, d, 1, bias=False); self.n7 = nn.BatchNorm2d(d)
        self.out = nn.Conv2d(d, 2, 1)
        idx = torch.tensor([[k + h if 0 <= k + h < SEMIS else SEMIS for k in range(KEYS)] for h in HARMONICS]); self.register_buffer('idx', idx)

    def features(self, x, louder=None):
        """[B, samples] -> [B, T, BINS]: levels in dB under a peak that decays `FALL` a second, 0..1 over 70 dB.
        `louder` [B]: something that many dB louder than all of it was heard just before."""
        x = F.pad(x, (WIN - HOP, 0)); fr = x.unfold(1, WIN, HOP) * self.win
        p = torch.view_as_real(torch.fft.rfft(fr)).pow(2).sum(-1) / WIN; db = 10 * torch.log10(p @ self.fb.T + 1e-9)
        top = db.amax(-1); T = top.shape[1]; fall = FALL * HOP / SR * torch.arange(T, device=x.device)
        up = top + fall
        if louder is not None: up = torch.maximum(up, torch.where(louder > 0, top.amax(1) + louder, -200.)[:, None])
        ref = torch.cummax(up, 1).values - fall
        return ((db - ref[..., None]) / 70 + 1).clamp(0, 1)

    def forward(self, f):
        x = f[:, None]
        x = F.relu(self.n1(self.c1(F.pad(x, (2, 2, 2, 0))))); x = F.relu(self.n2(self.c2(F.pad(x, (1, 1, 2, 0))))); x = F.relu(self.n3(self.c3(F.pad(x, (0, 0, 2, 0)))))
        x = F.pad(x, (0, 1)); B, C, T, _ = x.shape
        x = x[:, :, :, self.idx.flatten()].view(B, C, T, len(HARMONICS), KEYS).permute(0, 3, 1, 2, 4).reshape(B, C * len(HARMONICS), T, KEYS)
        x = F.relu(self.n4(self.key(x)))
        x = x + F.relu(self.n5(self.p1(self.t1(F.pad(x, (0, 0, 4, 0))))))
        x = x + F.relu(self.n6(self.p2(self.k1(x) + self.k2(x))))
        x = x + F.relu(self.n7(self.p3(self.t2(F.pad(x, (0, 0, 12, 0))))))
        y = self.out(x); return y[:, 0], y[:, 1]
