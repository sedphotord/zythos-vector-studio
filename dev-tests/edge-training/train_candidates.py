"""Compare three CoverageNet fine-tunes on a larger, disjoint synthetic corpus.

No brand fixture or Vectorizer export is used for training or checkpoint selection.
"""
import argparse
import hashlib
import json
import re
from pathlib import Path

import cv2
import numpy as np
import torch

from train import CoverageNet, corrupt
from train_details import draw_details, coverage_batch, evaluate


def expanded_detail(rng, index, validation=False):
    mode = index % 6
    if mode < 3:
        return draw_details(rng, index, validation)
    image = np.zeros((256, 256), np.uint8)
    if mode == 3:
        # Hold out both script font families; different strings and seeds as well.
        fonts = [cv2.FONT_HERSHEY_SCRIPT_SIMPLEX, cv2.FONT_HERSHEY_SCRIPT_COMPLEX] if validation else [
            cv2.FONT_HERSHEY_SIMPLEX, cv2.FONT_HERSHEY_PLAIN, cv2.FONT_HERSHEY_DUPLEX,
            cv2.FONT_HERSHEY_COMPLEX, cv2.FONT_HERSHEY_TRIPLEX, cv2.FONT_HERSHEY_COMPLEX_SMALL]
        text = ''.join(rng.choice(list('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789&'), int(rng.integers(2, 6))))
        font = int(rng.choice(fonts))
        if rng.random() < .35:
            font |= cv2.FONT_ITALIC
        thick = int(rng.integers(1, 8))
        (w, h), _ = cv2.getTextSize(text, font, 2, thick)
        scale = min(3.5, 440 / max(w, 1))
        (w, h), _ = cv2.getTextSize(text, font, scale, thick)
        cv2.putText(image, text, ((256 - w) // 2, (256 + h) // 2), font, scale, 255, thick, cv2.LINE_AA)
    elif mode == 4:
        # Repeated rings, inner counters, and several sizes in the same image.
        for row in range(3):
            for col in range(4):
                center = (34 + col * 61, 42 + row * 82)
                radius = int(rng.integers(8, 27))
                thickness = int(rng.integers(2, 9))
                cv2.circle(image, center, radius, 255, thickness, cv2.LINE_AA)
        if rng.random() < .5:
            cv2.line(image, (4, 128), (252, 128), 0, int(rng.integers(3, 10)), cv2.LINE_AA)
    else:
        # Straight stems, diagonal strokes, corners and narrow retained separations.
        for col in range(4):
            x = 15 + col * 61
            pts = np.array([[x, 219], [x + 23, 30], [x + 48, 219]], np.int32)
            thickness = int(rng.integers(2, 13))
            cv2.polylines(image, [pts], False, 255, thickness, cv2.LINE_AA)
            cv2.line(image, (x + 10, 145), (x + 37, 145), 255, thickness, cv2.LINE_AA)
    matrix = cv2.getRotationMatrix2D((128, 128), float(rng.uniform(-12, 12)), float(rng.uniform(.8, 1)))
    return cv2.resize(cv2.warpAffine(image, matrix, (256, 256)), (64, 64), interpolation=cv2.INTER_AREA)


def euler_expectation(mask):
    """Expected 4-connected Euler characteristic of independent soft pixels."""
    # Equivalent cubical-complex formula: vertices - edges + faces.
    # Avoid expanding all 16 local occupancy cases in the autograd graph.
    axes = (1, 2, 3)
    horizontal = mask[:, :, :, :-1]*mask[:, :, :, 1:]
    vertical = mask[:, :, :-1, :]*mask[:, :, 1:, :]
    squares = horizontal[:, :, :-1, :]*horizontal[:, :, 1:, :]
    return mask.sum(axes)-horizontal.sum(axes)-vertical.sum(axes)+squares.sum(axes)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cache', type=Path)
    parser.add_argument('checkpoint', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--epochs', type=int, default=3)
    parser.add_argument('--details', type=int, default=6000)
    parser.add_argument('--resume', action='store_true', help='Continue saved candidate checkpoints with a fresh optimizer')
    args = parser.parse_args()
    torch.set_num_threads(4)
    cv2.setNumThreads(1)
    torch.manual_seed(1826)
    rng = np.random.default_rng(1826)
    manifest = json.loads((args.cache / 'manifest.json').read_text())
    masks = np.fromfile(args.cache / 'coverage.bin', np.uint8).reshape(-1, 64, 64)
    families = [re.sub(r'-\d+$', '', Path(item['name']).stem) for item in manifest['names']]
    holdout = np.array([hashlib.sha256(name.encode()).digest()[0] < 38 for name in families])
    assert (~holdout).any() and holdout.any()
    original = coverage_batch(masks[holdout], np.random.default_rng(729))
    details = coverage_batch(np.stack([expanded_detail(np.random.default_rng(710000+i), i, True) for i in range(900)]), np.random.default_rng(740))
    detail_masks = np.stack([expanded_detail(rng, i) for i in range(args.details)])
    train_masks = np.concatenate([detail_masks, masks[~holdout]])
    x, target = coverage_batch(train_masks, np.random.default_rng(1830))
    teacher = CoverageNet().eval()
    teacher.load_state_dict(torch.load(args.checkpoint, weights_only=True, map_location='cpu'))
    with torch.no_grad():
        previous = torch.cat([teacher(batch).clamp(0, 1) for batch in x.split(48)])
    configurations = [
        {'name': 'conservative', 'lr': .00008, 'replay': 4., 'geometry': 0.},
        {'name': 'balanced', 'lr': .00014, 'replay': 2., 'geometry': .025},
        {'name': 'structure', 'lr': .00008, 'replay': 3., 'geometry': .075},
    ]
    report = {'architecture': 'CoverageNet, unchanged 3-convolution residual network',
              'training': {'synthetic': len(detail_masks), 'tabler': int((~holdout).sum()), 'total': len(x)},
              'validation': {'tabler': len(original[0]), 'details': len(details[0]), 'heldOutScriptFonts': True},
              'seed': 1826, 'source': {'name': manifest['source'], 'version': manifest['version'], 'license': manifest['license']},
              'baseline': {'tabler': evaluate(teacher, *original), 'details': evaluate(teacher, *details)}, 'candidates': []}
    args.output.mkdir(parents=True, exist_ok=True)
    print(json.dumps({key: value for key, value in report.items() if key != 'candidates'}), flush=True)
    for config in configurations:
        torch.manual_seed(1826)
        folder = args.output / config['name']
        folder.mkdir(exist_ok=True)
        model = CoverageNet().to(memory_format=torch.channels_last)
        model.load_state_dict(teacher.state_dict())
        optimizer = torch.optim.AdamW(model.parameters(), lr=config['lr'])
        loader = torch.utils.data.DataLoader(torch.utils.data.TensorDataset(x, target, previous), batch_size=48, shuffle=True)
        candidate = {'config': config, 'epochs': []}
        best = float('inf')
        if args.resume and (folder/'metrics.json').exists():
            candidate = json.loads((folder/'metrics.json').read_text())
            if candidate['config'] != config:
                raise ValueError('Candidate configuration changed')
            model.load_state_dict(torch.load(folder/'coverage-refiner.pt', weights_only=True, map_location='cpu'))
            best_row = candidate['best']
            best = best_row['details']['edgeMae'] + max(0, best_row['tabler']['mae']-report['baseline']['tabler']['mae'])*4
            if len(candidate['epochs']) < args.epochs:
                candidate['resumedWithFreshOptimizer'] = True
        for epoch in range(len(candidate['epochs'])+1, args.epochs+1):
            model.train()
            for inputs, expected, prior in loader:
                prediction = model(inputs)
                edge = (expected > .01) & (expected < .99)
                fidelity = ((prediction - expected).abs() * (1 + 3*edge)).mean()
                gradients = (prediction.diff(dim=3)-expected.diff(dim=3)).abs().mean() + (prediction.diff(dim=2)-expected.diff(dim=2)).abs().mean()
                replay = (prediction.clamp(0, 1)-prior).abs().mean()
                loss = fidelity + .3*gradients + config['replay']*replay
                if config['geometry']:
                    # A soft training signal only; final SVG topology is checked separately.
                    shape = torch.sigmoid((prediction-.5)*12)
                    target_shape = torch.sigmoid((expected-.5)*12)
                    loss += config['geometry'] * (euler_expectation(shape)-euler_expectation(target_shape)).abs().mean()/16
                optimizer.zero_grad()
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.)
                optimizer.step()
            row = {'epoch': epoch, 'tabler': evaluate(model, *original), 'details': evaluate(model, *details)}
            candidate['epochs'].append(row)
            # Only validation data select a checkpoint; brands remain reserved for SVG testing.
            selection = row['details']['edgeMae'] + max(0, row['tabler']['mae']-report['baseline']['tabler']['mae'])*4
            if selection < best:
                best = selection
                candidate['best'] = row
                torch.save(model.state_dict(), folder/'coverage-refiner.pt')
            (folder/'metrics.json').write_text(json.dumps(candidate, indent=2)+'\n')
            print(json.dumps({'candidate': config['name'], **row}), flush=True)
        report['candidates'].append(candidate)
        (args.output/'metrics.json').write_text(json.dumps(report, indent=2)+'\n')
    print('All candidate training runs finished. Runtime weights have not been replaced.', flush=True)


if __name__ == '__main__':
    main()
