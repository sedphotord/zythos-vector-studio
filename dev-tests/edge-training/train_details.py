"""Fine-tune coverage on small dots, serif glyphs and narrow openings."""
import argparse
import hashlib
import json
import re
from pathlib import Path

import cv2
import numpy as np
import torch

from train import CoverageNet, corrupt, score


def draw_details(rng, index, validation):
    image = np.zeros((256, 256), np.uint8)
    if index % 3 == 0:
        fonts = [cv2.FONT_HERSHEY_COMPLEX, cv2.FONT_HERSHEY_TRIPLEX, cv2.FONT_HERSHEY_COMPLEX_SMALL]
        font = fonts[0] if validation else fonts[(index // 3) % len(fonts)]
        alphabet = "KQ&HYUO" if validation else "ABSFRGNTIM"
        text = "".join(rng.choice(list(alphabet), size=rng.integers(2, 5)))
        thickness = int(rng.integers(3, 10))
        (w, h), _ = cv2.getTextSize(text, font, 2, thickness)
        scale = min(2.8, 225 / w * 2)
        (w, h), _ = cv2.getTextSize(text, font, scale, thickness)
        cv2.putText(image, text, ((256 - w) // 2, (256 + h) // 2), font, scale, 255, thickness, cv2.LINE_AA)
    elif index % 3 == 1:
        for row in range(3, 9):
            for col in range(3, 9):
                x = col * 22 + int(rng.integers(-4, 5))
                y = row * 22 + int(rng.integers(-4, 5))
                radius = int(rng.integers(3, 10))
                if (row + col) % 5:
                    cv2.circle(image, (x, y), radius, 255, -1, cv2.LINE_AA)
                else:
                    cv2.rectangle(image, (x - radius, y - radius), (x + radius, y + radius), 255, -1)
    else:
        gap = int(rng.integers(3, 15))
        width = int(rng.integers(4, 17))
        for row in range(3):
            y = 35 + row * 75
            cv2.line(image, (30, y + 39), (77, y), 255, width, cv2.LINE_AA)
            cv2.line(image, (77, y), (122, y + 39), 255, width, cv2.LINE_AA)
            cv2.line(image, (133 + gap, y), (133 + gap, y + 39), 255, width, cv2.LINE_AA)
            cv2.line(image, (151 + gap + width, y), (218, y + 39), 255, width, cv2.LINE_AA)
    angle = float(rng.uniform(-15, 15))
    matrix = cv2.getRotationMatrix2D((128, 128), angle, float(rng.uniform(.84, 1.04)))
    image = cv2.warpAffine(image, matrix, (256, 256))
    return cv2.resize(image, (64, 64), interpolation=cv2.INTER_AREA)


def coverage_batch(masks, rng):
    degraded = np.stack([corrupt(mask, rng) for mask in masks])
    return tuple(torch.from_numpy(a).unsqueeze(1).float() / 255 for a in (degraded, masks))


@torch.inference_mode()
def evaluate(model, inputs, target):
    prediction = torch.cat([model(batch) for batch in inputs.split(48)]).clamp(0, 1)
    edges = (target > .01) & (target < .99)
    return {**score(prediction, target),
            "edgeMae": (prediction - target).abs()[edges].mean().item()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--epochs", type=int, default=5)
    args = parser.parse_args()
    torch.set_num_threads(4)
    cv2.setNumThreads(1)
    torch.manual_seed(718)
    rng = np.random.default_rng(718)
    names = json.loads((args.cache / "manifest.json").read_text())["names"]
    masks = np.fromfile(args.cache / "coverage.bin", dtype=np.uint8).reshape(-1, 64, 64)
    families = [re.sub(r"-\d+$", "", Path(row["name"]).stem) for row in names]
    holdout = np.array([hashlib.sha256(name.encode()).digest()[0] < 38 for name in families])
    original = coverage_batch(masks[holdout], np.random.default_rng(729))
    details = coverage_batch(np.stack([draw_details(rng, i, True) for i in range(450)]), rng)
    detail_train = np.stack([draw_details(rng, i, False) for i in range(2100)])
    tabler_train = masks[rng.choice(np.flatnonzero(~holdout), 1800, replace=False)]
    training = coverage_batch(np.concatenate([detail_train, tabler_train]), rng)
    model = CoverageNet().to(memory_format=torch.channels_last)
    model.load_state_dict(torch.load(args.checkpoint, weights_only=True, map_location="cpu"))
    # Replay the previous model's predictions for the general icon subset.
    # The glyph-specific gradient loss otherwise shifts its broad contours.
    replay = torch.arange(len(training[0])) >= len(detail_train)
    teacher = torch.zeros_like(training[1])
    with torch.no_grad():
        teacher[replay] = torch.cat([model(batch).clamp(0, 1) for batch in training[0][replay].split(48)])
    loader = torch.utils.data.DataLoader(
        torch.utils.data.TensorDataset(*training, teacher, replay), batch_size=48, shuffle=True
    )
    optimizer = torch.optim.AdamW(model.parameters(), lr=.00024)
    args.output.mkdir(parents=True, exist_ok=True)
    report = {"train": len(training[0]), "validation": {"tabler": len(original[0]), "details": len(details[0])},
              "baseline": {"tabler": evaluate(model, *original), "details": evaluate(model, *details)},
              "epochs": []}
    print(json.dumps(report), flush=True)
    best = report["baseline"]["details"]["edgeMae"]
    for epoch in range(1, args.epochs + 1):
        model.train()
        for inputs, target, previous, replay_mask in loader:
            prediction = model(inputs)
            edge = (target > .01) & (target < .99)
            fidelity = ((prediction - target).abs() * (1 + 3 * edge)).mean()
            horizontal = (prediction.diff(dim=3) - target.diff(dim=3)).abs().mean()
            vertical = (prediction.diff(dim=2) - target.diff(dim=2)).abs().mean()
            replay_loss = ((prediction.clamp(0, 1) - previous).abs() * replay_mask.view(-1, 1, 1, 1)).mean()
            loss = fidelity + .3 * (horizontal + vertical) + 2 * replay_loss
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
        row = {"epoch": epoch, "tabler": evaluate(model, *original), "details": evaluate(model, *details)}
        report["epochs"].append(row)
        if row["details"]["edgeMae"] < best:
            torch.save(model.state_dict(), args.output / "coverage-refiner.pt")
            best = row["details"]["edgeMae"]
            report["best"] = row
        (args.output / "metrics.json").write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps(row), flush=True)


if __name__ == "__main__":
    main()
