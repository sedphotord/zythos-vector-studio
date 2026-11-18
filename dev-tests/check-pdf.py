"""Optional independent PDF raster check: pip install pymupdf pillow numpy."""
import sys
import tempfile
from pathlib import Path
import fitz
import numpy as np
from PIL import Image

folder = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(tempfile.gettempdir()) / "zythos-verification"
pdfs = list(folder.glob("*.pdf"))
assert pdfs, f"No PDF fixtures found in {folder}; run npm test first"
for pdf in pdfs:
    with fitz.open(pdf) as document:
        assert len(document) == 1, pdf.name
        page = document[0]
        assert not page.get_images(), f"{pdf.name}: vector export unexpectedly contains bitmap images"
        pixmap = page.get_pixmap(alpha=False)
        actual = np.frombuffer(pixmap.samples, np.uint8).reshape(pixmap.height, pixmap.width, 3)
    expected = np.asarray(Image.open(pdf.with_name(pdf.stem + "-export.png")).convert("RGB"))
    assert actual.shape == expected.shape, pdf.name
    error = np.abs(actual.astype(float) - expected.astype(float)).mean()
    assert error < 1, f"{pdf.name}: PDF differs from SVG, MAE {error}"
    print(f"{pdf.name}: independent vector PDF render agrees with SVG, MAE {error:.3f}")
