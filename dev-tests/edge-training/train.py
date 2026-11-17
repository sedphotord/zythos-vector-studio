"""Train an experimental coverage refiner with disjoint icon families."""
import argparse
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
import torch
from torch import nn


def corrupt(mask, rng):
    height, width = mask.shape
    small = int(rng.integers(21, 60))
    shifted = cv2.warpAffine(mask, np.float32([[1, 0, rng.uniform(-.3, .3)],
                                             [0, 1, rng.uniform(-.3, .3)]]),
                             (width, height), borderValue=0)
    reduced = cv2.resize(shifted, (small, small), interpolation=cv2.INTER_AREA)
    reduced = cv2.GaussianBlur(reduced, (3, 3), float(rng.uniform(.25, .7)))
    _, jpeg = cv2.imencode(".jpg", reduced, [cv2.IMWRITE_JPEG_QUALITY, int(rng.integers(38, 94))])
    decoded = cv2.imdecode(jpeg, cv2.IMREAD_GRAYSCALE)
    return cv2.resize(decoded, (width, height), interpolation=cv2.INTER_CUBIC)


class CoverageNet(nn.Module):
    def __init__(self):
        super().__init__()
        self.refine = nn.Sequential(nn.Conv2d(1, 12, 5, padding=2), nn.ReLU(),
                                    nn.Conv2d(12, 12, 3, padding=1), nn.ReLU(),
                                    nn.Conv2d(12, 1, 3, padding=1))
        nn.init.zeros_(self.refine[-1].weight)
        nn.init.zeros_(self.refine[-1].bias)

    def forward(self, x):
        return x + self.refine(x)


def score(prediction, target):
    mask = prediction >= .5
    expected = target >= .5
    return {
        "mae": (prediction.clamp(0, 1) - target).abs().mean().item(),
        "iou": ((mask & expected).sum() / (mask | expected).sum()).item(),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--resume", action="store_true", help="Fine-tune the best saved weights")
    parser.add_argument("--patience", type=int, default=0, help="Stop after this many epochs without a better IoU")
    args = parser.parse_args()
    torch.set_num_threads(4)
    cv2.setNumThreads(1)
    torch.manual_seed(492)
    manifest = json.loads((args.cache / "manifest.json").read_text())
    masks = np.fromfile(args.cache / "coverage.bin", dtype=np.uint8).reshape(-1, 64, 64)
    assert len(masks) == len(manifest["names"])
    # Keep outline/filled and numbered variants of each icon on the same side.
    import re
    families = [re.sub(r"-\d+$", "", Path(row["name"]).stem) for row in manifest["names"]]
    validation = np.array([hashlib.sha256(name.encode()).digest()[0] < 38 for name in families])
    rng = np.random.default_rng(492)
    corrupted = np.stack([corrupt(mask, rng) for mask in masks])
    tensor = lambda a: torch.from_numpy(a).unsqueeze(1).float() / 255
    x, y = tensor(corrupted[~validation]), tensor(masks[~validation])
    vx, vy = tensor(corrupted[validation]), tensor(masks[validation])
    data = torch.utils.data.DataLoader(torch.utils.data.TensorDataset(x, y), batch_size=48, shuffle=True)
    model = CoverageNet().to(memory_format=torch.channels_last)
    optimizer = torch.optim.AdamW(model.parameters(), lr=.002)
    args.output.mkdir(parents=True, exist_ok=True)
    args.output.joinpath("Tabler-MIT.txt").write_bytes(
        (args.cache / "node_modules/@tabler/icons/LICENSE").read_bytes())
    report = {"source": manifest["source"], "version": manifest["version"], "license": manifest["license"],
              "train": len(x), "validation": len(vx), "baseline": score(vx, vy), "epochs": []}
    print(json.dumps({k: v for k, v in report.items() if k != "epochs"}), flush=True)
    best = -1
    first_epoch = 1
    if args.resume:
        saved_report = json.loads((args.output / "metrics.json").read_text())
        if any(saved_report[key] != value for key, value in report.items() if key != "epochs"):
            raise ValueError("The saved training report belongs to a different data split or baseline")
        model.load_state_dict(torch.load(args.output / "coverage-refiner.pt", weights_only=True))
        report = saved_report
        best = report["best"]["iou"]
        first_epoch = report["epochs"][-1]["epoch"] + 1
        optimizer.param_groups[0]["lr"] = .0006
    stale_epochs = 0
    for epoch in range(first_epoch, first_epoch + args.epochs):
        model.train()
        for batch, target in data:
            output = model(batch)
            # Soft coverage at anti-aliased boundaries needs more weight than blank canvas.
            edge = (target - .5).abs() < .48
            loss = ((output - target).square() * (1 + 3 * edge)).mean()
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
        model.eval()
        with torch.no_grad():
            predictions = torch.cat([model(part) for part in vx.split(48)])
            metrics = {"epoch": epoch, **score(predictions, vy)}
        report["epochs"].append(metrics)
        if metrics["iou"] > best:
            best = metrics["iou"]
            report["best"] = metrics
            torch.save(model.state_dict(), args.output / "coverage-refiner.pt")
            stale_epochs = 0
        else:
            stale_epochs += 1
        (args.output / "metrics.json").write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps(metrics), flush=True)
        if args.patience > 0 and stale_epochs >= args.patience:
            print(f"Validation IoU stopped improving for {stale_epochs} epochs.", flush=True)
            break


if __name__ == "__main__":
    main()
