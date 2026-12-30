#!/usr/bin/env bash
# Download the sky model behind sky masks (roadmap 4.23) into $1, or models/sky:
# xiongzhu666's U²-Net sky segmentation (`skyseg`, MIT), as published on Hugging Face
# (JianyuanWang/skyseg, its ONNX export as is: fp32, 320×320), pinned here by revision and
# hash. `MAP_MODELS.sky` (packages/pipeline) names it: another model or another export is
# another name there (and another file), and every sky map is made again.
# Files already present are only checked.
set -euo pipefail
cd "$(dirname "$0")/.."
dir="${1:-models/sky}"
mkdir -p "$dir"
revision=3ba8c6df1d9ba9ff26f637c7ba9568ac11a9aa7f
source="https://huggingface.co/JianyuanWang/skyseg/resolve/$revision"

while read -r sha name upstream; do
  if [[ ! -f "$dir/$name" ]]; then
    echo "fetching $name"
    curl -fsSL --proto '=https' --retry 3 -o "$dir/$name.part" "$source/$upstream"
    mv "$dir/$name.part" "$dir/$name"
  fi
  echo "$sha  $dir/$name" | sha256sum --quiet -c -
done <<'LIST'
ab9c34c64c3d821220a2886a4a06da4642ffa14d5b30e8d5339056a089aa1d39 skyseg-u2net-v1.onnx skyseg.onnx
LIST
echo "sky models ok ($dir)"
