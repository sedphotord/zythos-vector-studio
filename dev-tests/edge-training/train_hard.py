"""Mine the production refiner's own failures and fine-tune on them.

The pool is synthetic (Tabler icons plus drawn text, dots, rings and strokes with fresh seeds).
Brand fixtures are never used for mining, training or checkpoint selection; they only judge
the finished candidate through the SVG benchmark.

    python train_hard.py <cache> <production.pt> <output-dir> [--epochs 4]
"""
import argparse
import hashlib
import json
import re
from pathlib import Path

import cv2
import numpy as np
import torch

from train import CoverageNet
from train_details import coverage_batch, evaluate
from train_candidates import expanded_detail, euler_expectation

MODES = ['letters', 'dots', 'narrow gaps', 'script/serif text', 'rings', 'strokes and corners']


def topology(mask):
    """(components, holes) of a binary mask: 4-connected ink, 8-connected background."""
    binary = (mask >= .5).astype(np.uint8)
    components = cv2.connectedComponents(binary, connectivity=4)[0] - 1
    padded = np.pad(1 - binary, 1, constant_values=1)
    holes = cv2.connectedComponents(padded, connectivity=8)[0] - 2
    return components, holes


@torch.inference_mode()
def failure_table(model, inputs, target):
    """Per-sample failure measures of `model` against the clean coverage."""
    prediction = torch.cat([model(batch) for batch in inputs.split(64)]).clamp(0, 1)
    rows = []
    for p, t in zip(prediction[:, 0].numpy(), target[:, 0].numpy()):
        edges = (t > .01) & (t < .99)
        pc, ph = topology(p)
        tc, th = topology(t)
        rows.append({'edge': float(np.abs(p - t)[edges].mean()) if edges.any() else 0.,
                     'topo': abs(pc - tc) + abs(ph - th),
                     'iou': float(((p >= .5) & (t >= .5)).sum() / max(1, ((p >= .5) | (t >= .5)).sum()))})
    return rows


def hardness(rows):
    edge = np.array([r['edge'] for r in rows])
    topo = np.array([r['topo'] for r in rows], float)
    return edge / (np.median(edge) + 1e-9) + 1.5 * np.minimum(topo, 4) + 3 * (1 - np.array([r['iou'] for r in rows]))


def summary(rows):
    return {'edgeMae': float(np.mean([r['edge'] for r in rows])),
            'topologyErrorRate': float(np.mean([r['topo'] > 0 for r in rows])),
            'meanTopologyError': float(np.mean([r['topo'] for r in rows])),
            'iou': float(np.mean([r['iou'] for r in rows]))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cache', type=Path)
    parser.add_argument('checkpoint', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--epochs', type=int, default=4)
    parser.add_argument('--pool', type=int, default=9000)
    parser.add_argument('--keep', type=float, default=.3, help='fraction of each pool kept as failures')
    args = parser.parse_args()
    torch.set_num_threads(4)
    cv2.setNumThreads(1)
    torch.manual_seed(2026)
    manifest = json.loads((args.cache / 'manifest.json').read_text())
    masks = np.fromfile(args.cache / 'coverage.bin', np.uint8).reshape(-1, 64, 64)
    families = [re.sub(r'-\d+$', '', Path(item['name']).stem) for item in manifest['names']]
    holdout = np.array([hashlib.sha256(name.encode()).digest()[0] < 38 for name in families])

    teacher = CoverageNet().eval()
    teacher.load_state_dict(torch.load(args.checkpoint, weights_only=True, map_location='cpu'))

    # Fixed validation, shared with the earlier candidate comparison (different from every training seed).
    original = coverage_batch(masks[holdout], np.random.default_rng(729))
    details = coverage_batch(np.stack([expanded_detail(np.random.default_rng(710000 + i), i, True) for i in range(900)]), np.random.default_rng(740))

    # Mined training failures: fresh seeds (2026xxxx), never the validation seeds.
    pool_masks = np.stack([expanded_detail(np.random.default_rng(20260000 + i), i) for i in range(args.pool)])
    pool_modes = np.arange(args.pool) % 6
    pool_x, pool_t = coverage_batch(pool_masks, np.random.default_rng(2027))
    pool_rows = failure_table(teacher, pool_x, pool_t)
    tabler_masks = masks[~holdout]
    tab_x, tab_t = coverage_batch(tabler_masks, np.random.default_rng(2028))
    tab_rows = failure_table(teacher, tab_x, tab_t)

    def hardest(rows, fraction):
        score = hardness(rows)
        return np.argsort(-score)[:max(1, int(len(rows) * fraction))]
    hard_pool = hardest(pool_rows, args.keep)
    hard_tab = hardest(tab_rows, args.keep)

    # Held-out hard validation: separate seeds, mined the same way, not used to train.
    val_masks = np.stack([expanded_detail(np.random.default_rng(88000000 + i), i, True) for i in range(3000)])
    val_x, val_t = coverage_batch(val_masks, np.random.default_rng(2029))
    val_rows = failure_table(teacher, val_x, val_t)
    val_hard = hardest(val_rows, .2)
    hv_x, hv_t = val_x[val_hard], val_t[val_hard]

    breakdown = {}
    for mode, name in enumerate(MODES):
        ids = [i for i in hard_pool if pool_modes[i] == mode]
        breakdown[name] = {'mined': len(ids), 'poolTopologyErrorRate': float(np.mean([pool_rows[i]['topo'] > 0 for i in np.flatnonzero(pool_modes == mode)]))}
    report = {
        'method': 'hard-example mining of the production CoverageNet on synthetic pools; brands untouched',
        'pool': {'synthetic': args.pool, 'tablerTrain': len(tabler_masks), 'keptFraction': args.keep,
                 'minedSynthetic': len(hard_pool), 'minedTabler': len(hard_tab)},
        'productionFailures': {'syntheticPool': summary(pool_rows), 'tablerTrain': summary(tab_rows),
                               'heldOutHardValidation': summary([val_rows[i] for i in val_hard])},
        'failuresByFamily': breakdown,
        'baseline': {'tabler': evaluate(teacher, *original), 'details': evaluate(teacher, *details),
                     'hard': summary(failure_table(teacher, hv_x, hv_t))},
        'candidates': [],
    }
    args.output.mkdir(parents=True, exist_ok=True)
    print(json.dumps(report, indent=1), flush=True)

    # Training set: the whole pool once, plus mined failures repeated, so failures are ~half of each epoch.
    x = torch.cat([pool_x, tab_x, pool_x[hard_pool].repeat(2, 1, 1, 1), tab_x[hard_tab].repeat(2, 1, 1, 1)])
    target = torch.cat([pool_t, tab_t, pool_t[hard_pool].repeat(2, 1, 1, 1), tab_t[hard_tab].repeat(2, 1, 1, 1)])
    with torch.no_grad():
        previous = torch.cat([teacher(batch).clamp(0, 1) for batch in x.split(64)])
    baseline_hard = report['baseline']['hard']
    configs = [{'name': 'hard-conservative', 'lr': .00008, 'replay': 3., 'geometry': .02},
               {'name': 'hard-structure', 'lr': .00012, 'replay': 2., 'geometry': .06}]
    for config in configs:
        torch.manual_seed(2026)
        folder = args.output / config['name']
        folder.mkdir(exist_ok=True)
        model = CoverageNet().to(memory_format=torch.channels_last)
        model.load_state_dict(teacher.state_dict())
        optimizer = torch.optim.AdamW(model.parameters(), lr=config['lr'])
        loader = torch.utils.data.DataLoader(torch.utils.data.TensorDataset(x, target, previous), batch_size=64, shuffle=True)
        candidate = {'config': config, 'epochs': []}
        best = float('inf')
        for epoch in range(1, args.epochs + 1):
            model.train()
            for inputs, expected, prior in loader:
                prediction = model(inputs)
                edge = (expected > .01) & (expected < .99)
                fidelity = ((prediction - expected).abs() * (1 + 3 * edge)).mean()
                gradients = (prediction.diff(dim=3) - expected.diff(dim=3)).abs().mean() + (prediction.diff(dim=2) - expected.diff(dim=2)).abs().mean()
                replay = (prediction.clamp(0, 1) - prior).abs().mean()
                loss = fidelity + .3 * gradients + config['replay'] * replay
                shape = torch.sigmoid((prediction - .5) * 12)
                loss += config['geometry'] * (euler_expectation(shape) - euler_expectation(torch.sigmoid((expected - .5) * 12))).abs().mean() / 16
                optimizer.zero_grad()
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.)
                optimizer.step()
            model.eval()
            row = {'epoch': epoch, 'tabler': evaluate(model, *original), 'details': evaluate(model, *details),
                   'hard': summary(failure_table(model, hv_x, hv_t))}
            candidate['epochs'].append(row)
            # Selection uses validation only; ordinary Tabler error may not drift beyond 0.0005.
            drift = max(0, row['tabler']['mae'] - report['baseline']['tabler']['mae'] - .0005) * 40
            selection = row['hard']['edgeMae'] + .002 * row['hard']['meanTopologyError'] + drift
            if selection < best:
                best = selection
                candidate['best'] = row
                torch.save(model.state_dict(), folder / 'coverage-refiner.pt')
            (folder / 'metrics.json').write_text(json.dumps(candidate, indent=2) + '\n')
            print(json.dumps({'candidate': config['name'], **row}), flush=True)
        report['candidates'].append(candidate)
        (args.output / 'metrics.json').write_text(json.dumps(report, indent=2) + '\n')
    print('Done. Runtime weights have not been replaced.', flush=True)


if __name__ == '__main__':
    main()
