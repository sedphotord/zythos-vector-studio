"""Exercise the learned coverage on independent brand silhouettes."""
import json
import sys
from pathlib import Path

import cv2
import numpy as np
import torch

from train import CoverageNet


def save_ink(path, coverage):
    image = np.rint(255 * (1 - np.clip(coverage, 0, 1))).astype(np.uint8)
    if not cv2.imwrite(str(path), image):
        raise OSError(path)


def main():
    fixtures, output = map(Path, sys.argv[1:3])
    torch.set_num_threads(4)
    model = CoverageNet().eval()
    model.load_state_dict(torch.load(output / "coverage-refiner.pt", weights_only=True))
    report = json.loads((fixtures / "brands.json").read_text())
    cases = []
    for name in report["names"]:
        source = cv2.imread(str(fixtures / (name + "-source.png")), cv2.IMREAD_UNCHANGED)
        alpha = source[:, :, 3].astype(np.float32) / 255
        save_ink(fixtures / (name + "_gt.png"), alpha)
        for size in (32, 48, 80):
            down = cv2.resize(alpha, (size, size), interpolation=cv2.INTER_AREA)
            down = cv2.GaussianBlur(down, (3, 3), .4)
            _, encoded = cv2.imencode(".jpg", np.rint(down * 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, 58])
            low = cv2.imdecode(encoded, cv2.IMREAD_GRAYSCALE).astype(np.float32) / 255
            up = cv2.resize(low, (2 * size, 2 * size), interpolation=cv2.INTER_CUBIC).clip(0, 1)
            with torch.inference_mode():
                refined = model(torch.from_numpy(up).unsqueeze(0).unsqueeze(0))[0, 0].numpy().clip(0, 1)
            save_ink(fixtures / f"{name}_{size}.png", low)
            save_ink(fixtures / f"{name}_{size}bicubic.png", up)
            save_ink(fixtures / f"{name}_{size}model.png", refined)
            target = cv2.resize(alpha, up.shape[::-1], interpolation=cv2.INTER_AREA)
            edge = (target > .01) & (target < .99)
            cases.append({"brand": name, "size": size,
                          "bicubicEdgeMAE": float(np.abs(up - target)[edge].mean()),
                          "modelEdgeMAE": float(np.abs(refined - target)[edge].mean())})
    report["cases"] = cases
    (output / "brand-coverage-metrics.json").write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
