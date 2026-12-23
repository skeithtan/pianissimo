"""How well a listener hears a recording: for every attack of a known path, the strongest output of each
key shortly after it. Keys of the struck group against keys nobody struck.

  python hear.py <recording.wav> <path.json> <bars.json> <listener.pt | notes.json> ..."""
import json, sys
import numpy as np, scipy.io.wavfile as wf, scipy.signal as sg

def measure(best, path, pitches):
    pos, neg, low = [], [], []
    for i, (t, g) in enumerate(path):
        near = set().union(*(pitches[h] for tt, h in path[max(0, i - 3):i + 4] if abs(tt - t) < .4)); v = best(t)
        for k in range(21, 109):
            if k in pitches[g]: pos.append(v[k - 21]); low.append(k < 55)
            elif k not in near: neg.append(v[k - 21])
    pos, neg, low = np.array(pos), np.array(neg), np.array(low); out = []
    for far in (.003, .01, .03): th = np.quantile(neg, 1 - far); out.append((np.mean(pos > th), np.mean(pos[low] > th), np.mean(pos[~low] > th)))
    r = np.argsort(np.argsort(np.concatenate([pos, neg]) + 1e-9 * np.random.default_rng(0).random(len(pos) + len(neg)))); auc = (r[:len(pos)].mean() - (len(pos) - 1) / 2) / len(neg)
    return auc, out

if __name__ == '__main__':
    path = [(p[0], p[1]) for p in json.load(open(sys.argv[2]))]; pitches = [set(p) for p in json.load(open(sys.argv[3]))['pitches']]; sr, x = wf.read(sys.argv[1]); x = x.astype(np.float32) / 32768
    for f in sys.argv[4:]:
        if f.endswith('.json'):
            N = np.array([n[:3] for n in json.load(open(f))])
            def best(t):
                v = np.zeros(88); q = N[np.abs(N[:, 0] - t) < .06]
                for _, k, s in q: v[int(k) - 21] = max(v[int(k) - 21], s + 1)
                return v
        else:
            import torch
            from net import Ear
            c = torch.load(f, map_location='cpu'); net = Ear(*c['cfg']); net.load_state_dict(c['state']); net.eval()
            y = sg.resample_poly(x, 16000, sr) if sr != 16000 else x
            with torch.no_grad(): L = net(net.features(torch.tensor(y.astype(np.float32))[None, : len(y) // 320 * 320]))[0][0].numpy()
            def best(t, L=L): j = int(np.ceil((t + .04) * 50)) - 1; return L[max(0, j - 2):j + 4].max(0) if j < len(L) else np.full(88, -20.)
        auc, o = measure(best, path, pitches)
        print(f"{f.split('/')[-1]:34s} AUC {auc:.4f}  heard at 0.3/1/3% false keys: " + '  '.join(f'{100*a:.0f}% (low {100*b:.0f}, high {100*c:.0f})' for a, b, c in o))
