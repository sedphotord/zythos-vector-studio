"""Evaluate the grayscale model on separate ink masks of flat-color artwork."""
import argparse
import json
from itertools import combinations
from pathlib import Path

import cv2
import numpy as np
import torch

from train import CoverageNet


def separate(raster, palette):
    pixels = raster.reshape(-1, 3).astype(np.float32)
    coverage = np.zeros((len(pixels), len(palette)), np.float32)
    error = np.full(len(pixels), np.inf)
    for first, second in combinations(range(len(palette)), 2):
        origin = palette[first]
        axis = palette[second] - origin
        amount = np.clip((pixels - origin) @ axis / (axis @ axis), 0, 1)
        residual = pixels - origin - amount[:, None] * axis
        squared = (residual ** 2).sum(axis=1)
        improved = squared < error
        coverage[improved] = 0
        coverage[improved, first] = 1 - amount[improved]
        coverage[improved, second] = amount[improved]
        error[improved] = squared[improved]
    return coverage.reshape(*raster.shape[:2], len(palette))


def place(image, size):
    height, width = image.shape[:2]
    factor = size * 0.84 / max(width, height)
    resized = cv2.resize(image, (round(width * factor), round(height * factor)), interpolation=cv2.INTER_AREA)
    top = (size - resized.shape[0]) // 2
    left = (size - resized.shape[1]) // 2
    canvas = np.full((size, size, 3), 255, np.uint8)
    canvas[top:top + resized.shape[0], left:left + resized.shape[1]] = resized
    return canvas


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path)
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    torch.set_num_threads(2)
    cv2.setNumThreads(1)
    original = cv2.imread(str(args.image), cv2.IMREAD_COLOR)
    if original is None:
        raise OSError(args.image)
    height, width = original.shape[:2]
    model = CoverageNet().eval()
    model.load_state_dict(torch.load(args.checkpoint, weights_only=True, map_location="cpu"))
    args.output.mkdir(parents=True, exist_ok=True)
    cases = []
    brands = {
        # BGR anchors from the flat inks in the source designs.
        "samsungoval": ((0, 6, 89, 48), [[255, 255, 255], [123, 38, 42]]),
        "shell": ((91, 308, 143, 355), [[255, 255, 255], [14, 30, 227], [3, 211, 253]]),
    }
    for name, (bounds, colors) in brands.items():
        x0, y0, x1, y1 = bounds
        image = original[round(y0 * height / 366):round(y1 * height / 366),
                         round(x0 * width / 650):round(x1 * width / 650)]
        palette = np.asarray(colors, np.float32)
        target = place(image, 192)
        cv2.imwrite(str(args.output / f"{name}_gt.png"), target)
        for size in (48, 80):
            source = place(image, size)
            separated = separate(source, palette)
            expanded = cv2.resize(separated, (size * 2, size * 2), interpolation=cv2.INTER_CUBIC).clip(0, 1)
            samples = torch.from_numpy(expanded[..., 1:].transpose(2, 0, 1).copy())[:, None]
            with torch.inference_mode():
                ink = model(samples)[:, 0].numpy().transpose(1, 2, 0).clip(0, 1)
            ink /= np.maximum(1, ink.sum(axis=2, keepdims=True))
            candidate = (255 * (1 - ink.sum(axis=2, keepdims=True)) + ink @ palette[1:]).round().astype(np.uint8)
            bicubic = cv2.resize(source, (size * 2, size * 2), interpolation=cv2.INTER_CUBIC)
            for suffix, image in [("", source), ("bicubic", bicubic), ("model", candidate)]:
                cv2.imwrite(str(args.output / f"{name}_{size}{suffix}.png"), image)
            cases.append({"brand": name, "size": size})
    (args.output / "cases.json").write_text(json.dumps(cases, indent=2) + "\n")


if __name__ == "__main__":
    main()
