"""Scan site/fonts and write site/fonts/fonts.json for the Dev > Fonts picker."""
import json, pathlib, re

FONTS = pathlib.Path(__file__).resolve().parent.parent / "site" / "fonts"
EXT = {".woff2", ".woff", ".ttf", ".otf"}
FONTS.mkdir(parents=True, exist_ok=True)


def nice(stem):
    s = re.sub(r"[-_ ](regular|variable|vf|wght|medium|bold|italic)\b.*$", "", stem, flags=re.I)
    s = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", s.replace("-", " ").replace("_", " "))
    return s.strip()


fams = {}
for p in sorted(FONTS.iterdir()):
    if p.suffix.lower() in EXT:
        name = nice(p.stem)
        best = fams.get(name)
        if best is None or re.search(r"regular|variable", p.stem, re.I):
            fams[name] = p.name
out = [{"name": n, "file": f} for n, f in fams.items()]
(FONTS / "fonts.json").write_text(json.dumps(out, indent=2), encoding="utf-8")
print(f"{len(out)} font(s):", ", ".join(fams) or "none (drop .woff2/.ttf/.otf files into site/fonts)")