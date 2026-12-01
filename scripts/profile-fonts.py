"""Generate the text optical sizes from the bundled Inter source.

Requires fonttools 4.68.0. Normal builds use the checked-in font files.
"""

from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont


root = Path(__file__).resolve().parent.parent / "fonts"
for filename, family, size, weight in (
    ("ProfileText", "Skyshot Profile Text", 15, None),
    ("ProfileCompact", "Skyshot Profile Compact", 24.3, 700),
    ("ProfileDisplay", "Skyshot Profile Display", 30, 700),
    # Post body and headers use regular through semibold. Limit the bundled font to those weights.
    ("PostText", "Skyshot Post Text", 16.9, (400, 400, 600)),
):
    axes = {"opsz": size}
    if weight is not None:
        axes["wght"] = weight
    font = instantiateVariableFont(
        TTFont(root / "InterVariable.ttf", recalcTimestamp=False),
        axes,
        inplace=True,
    )
    names = font["name"]
    for entry in list(names.names):
        if entry.nameID in (1, 3, 4, 6, 16, 21, 25):
            value = family.replace(" ", "") if entry.nameID in (6, 25) else family
            names.setName(value, entry.nameID, entry.platformID, entry.platEncID, entry.langID)
    if filename == "PostText":
        # The renderer uses glyph IDs. Omit glyph names to stay within the WASM size budget.
        font["post"].formatType = 3.0
    font.save(root / f"{filename}.ttf")
