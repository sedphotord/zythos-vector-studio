"""Export the best coverage checkpoint for the browser's convolution runner."""
import json
import sys
from pathlib import Path

import torch


checkpoint, destination = map(Path, sys.argv[1:3])
state = torch.load(checkpoint, weights_only=True, map_location="cpu")
layers = [
    {kind: [round(value, 8) for value in state[f"refine.{index}.{kind}"].flatten().tolist()]
     for kind in ("weight", "bias")}
    for index in (0, 2, 4)
]
destination.write_text(json.dumps(layers, separators=(",", ":")) + "\n", encoding="utf-8")
