#!/usr/bin/env bash
# Download the depth model behind depth masks (roadmap 4.23) into $1, or models/depth:
# Distill-Any-Depth Small (MIT), exported to ONNX by scripts/export-depth-model.py from
# its official weights, and kept as an asset of this repository's `depth-models-v1`
# release, pinned here by hash. `DEPTH_MODEL` (packages/pipeline) names it: another model or
# another export is another name there (and another file), and every map is made again.
# Files already present are only checked.
set -euo pipefail
cd "$(dirname "$0")/.."
dir="${1:-models/depth}"
mkdir -p "$dir"
release=https://github.com/thibautRe/rawtisserie/releases/download/depth-models-v1

while read -r sha name; do
  if [[ ! -f "$dir/$name" ]]; then
    echo "fetching $name"
    curl -fsSL --proto '=https' --retry 3 -o "$dir/$name.part" "$release/$name"
    mv "$dir/$name.part" "$dir/$name"
  fi
  echo "$sha  $dir/$name" | sha256sum --quiet -c -
done <<'LIST'
040f3351c2c30d8e46d4db300305f2ace805a77045fa58e7844060e436e14485 distill-any-depth-small-v1.onnx
LIST
echo "depth models ok ($dir)"
