"""Trains the listener on endless synthetic practice audio.

  python train.py <data dir> <out.pt> <minutes> [--init old.pt] [--lr 3e-3]"""
import argparse, math, os, time
os.environ['OMP_NUM_THREADS'] = '1'
import numpy as np, torch
from torch.utils.data import IterableDataset, DataLoader, get_worker_info
from net import Ear, KEYS
from mix import Mixer

class Stream(IterableDataset):
    def __init__(self, data, sec, seed): self.a = (data, sec, seed)
    def __iter__(self):
        d, s, seed = self.a; w = get_worker_info(); torch.set_num_threads(1); m = Mixer(d, s, seed * 100 + (w.id if w else 0))
        while True: yield m.segment()

if __name__ == '__main__':
    ap = argparse.ArgumentParser(); ap.add_argument('data'); ap.add_argument('out'); ap.add_argument('minutes', type=float); ap.add_argument('--init'); ap.add_argument('--lr', type=float, default=3e-3)
    ap.add_argument('--batch', type=int, default=10); ap.add_argument('--sec', type=float, default=4); ap.add_argument('--workers', type=int, default=2); ap.add_argument('--cfg', default='10,16,16,48'); ap.add_argument('--seed', type=int, default=1)
    a = ap.parse_args(); dev = 'mps' if torch.backends.mps.is_available() else 'cpu'
    net = Ear(*map(int, a.cfg.split(','))).to(dev)
    if a.init: net.load_state_dict(torch.load(a.init, map_location=dev)['state'])
    print('parameters', sum(p.numel() for p in net.parameters())); opt = torch.optim.AdamW(net.parameters(), a.lr, weight_decay=1e-3); POS = 4.
    ld = iter(DataLoader(Stream(a.data, a.sec, a.seed), batch_size=a.batch, num_workers=a.workers, prefetch_factor=4)); t0 = time.time(); step = 0; run = None; last = 0
    while True:
        done = (time.time() - t0) / 60 / a.minutes
        if done >= 1: break
        for g in opt.param_groups: g['lr'] = a.lr * min(1, (step + 1) / 200) * (.5 + .5 * math.cos(math.pi * done)) + 1e-5
        x, l, s, w = [q.to(dev, non_blocking=True) for q in next(ld)]
        with torch.no_grad(): f = net.features(x, (torch.rand(len(x), device=dev) * 40 - 20).clamp(min=0))
        on, sd = net(f); lw = w * (1 + (POS - 1) * l)
        loss = (torch.nn.functional.binary_cross_entropy_with_logits(on, l, reduction='none') * lw).sum() / l.sum().clamp(min=20) + .15 * torch.nn.functional.binary_cross_entropy_with_logits(sd, s)
        opt.zero_grad(set_to_none=True); loss.backward(); torch.nn.utils.clip_grad_norm_(net.parameters(), 1.); opt.step(); step += 1
        v = loss.item()                                 # waits for the graphics chip: no backlog
        if step % 25 == 0:
            run = v if run is None else .9 * run + .1 * v
            if time.time() - last > 30: last = time.time(); print(f'{(last - t0) / 60:5.1f} min step {step} loss {run:.3f}', flush=True); torch.save({'state': net.state_dict(), 'cfg': net.cfg, 'step': step}, a.out)
    torch.save({'state': net.state_dict(), 'cfg': net.cfg, 'step': step}, a.out); print('saved', a.out, 'steps', step)
