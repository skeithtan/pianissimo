"""Writes a trained listener for the app (src/core/hearing/weights.ts, half precision, base64) and a
short check of it (sound in, log-odds out) for ear.test.ts.

  python export.py <listener.pt> <app root>"""
import base64, json, sys
import numpy as np, torch
from net import Ear, HOP, HARMONICS

c = torch.load(sys.argv[1], map_location='cpu'); net = Ear(*c['cfg']); net.load_state_dict(c['state']); net.eval(); root = sys.argv[2]; A, B, C, D = c['cfg']
def fold(conv, norm):   # batch normalization into the weights before it
    g = norm.weight / torch.sqrt(norm.running_var + norm.eps); return conv.weight * g[:, None, None, None], norm.bias - norm.running_mean * g
parts = []
def add(x, n): x = x.detach().numpy().astype(np.float32).ravel(); assert len(x) == n, (len(x), n); parts.append(x)
for conv, norm, ch, out, k in ((net.c1, net.n1, 1, A, 5), (net.c2, net.n2, A, B, 3), (net.c3, net.n3, B, C, 3)):
    w, b = fold(conv, norm); add(w.permute(2, 3, 1, 0), 3 * out * k * ch); add(b, out)      # time, frequency, in, out
w, b = fold(net.key, net.n4); add(w.view(D, len(HARMONICS), C).permute(1, 2, 0), len(HARMONICS) * D * C); add(b, D)
def block(depth, point, norm):
    for conv in depth: add(conv.weight.view(D, -1).T, conv.weight.numel())
    w, b = fold(point, norm); add(w.view(D, D).T, D * D); add(b, D)
block([net.t1], net.p1, net.n5); block([net.k1, net.k2], net.p2, net.n6); block([net.t2], net.p3, net.n7)
add(net.out.weight[0], D); add(net.out.bias[0:1], 1)
flat = np.concatenate(parts); half = flat.astype(np.float16)
text = base64.b64encode(half.tobytes()).decode()
open(f'{root}/src/core/hearing/weights.ts', 'w').write('/**\n * The trained listener: ' + str(len(flat)) + ' numbers in half precision. Written by scripts/follow-lab/export.py; do not edit.\n */\n/* prettier-ignore */\nexport const SHAPE = ' + json.dumps(list(c['cfg'])) + ' as const\nexport const WEIGHTS =\n  \'' + text + "'\n")
# the check runs on the half-precision weights too, through the original network
r = np.random.default_rng(3); n = HOP * 60; t = np.arange(n) / 16000; y = r.normal(0, 1e-3, n)
for f0, at in ((261.63, .2), (329.63, .45), (392., .45), (98., .7)):
    e = np.where(t >= at, np.exp(-(t - at) * 3), 0); y += .15 * e * sum(np.sin(2 * np.pi * f0 * h * (t - at)) / h ** 1.5 for h in range(1, 9))
y = np.round(y * 8192) / 8192
with torch.no_grad(): L = net(net.features(torch.tensor(y.astype(np.float32))[None]))[0][0].numpy()
json.dump({'sound': [int(v) for v in y * 8192], 'odds': [[round(float(v), 3) for v in L[i]] for i in (9, 13, 25, 38, 59)], 'frames': [9, 13, 25, 38, 59]}, open(f'{root}/tests/fixtures/ear-check.json', 'w'))
print('numbers', len(flat), 'text KB', len(text) // 1024)
