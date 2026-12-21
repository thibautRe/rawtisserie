#!/usr/bin/env bash
# Download the image–text model behind search by description (roadmap 8.16) into $1, or
# models/embeddings: Google's SigLIP 2 (base, patch 16, 224 px; Apache-2.0), as
# onnx-community's ONNX export, pinned by revision and hash. The image encoder in fp32
# (int8 moved the embeddings too far), the text encoder in fp16 (the same results as
# fp32 at half the size). The server's `EMBEDDING_MODEL` names this set: another model
# or another export is another name there, and every photo is embedded again.
# Files already present are only checked.
set -euo pipefail
cd "$(dirname "$0")/.."
dir="${1:-models/embeddings}/siglip2-base-patch16-224"
mkdir -p "$dir"
repo=https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX/resolve
rev=dedd1e35000301332db9d8d769b3c0f9d5af72ad

while read -r sha file; do
  name=$(basename "$file")
  if [[ ! -f "$dir/$name" ]]; then
    echo "fetching $name"
    curl -fsSL --proto '=https' --retry 3 -o "$dir/$name.part" "$repo/$rev/$file"
    mv "$dir/$name.part" "$dir/$name"
  fi
  echo "$sha  $dir/$name" | sha256sum --quiet -c -
done <<'LIST'
c0573e3f4140c3a7c4e9cc5912bd6b26a033b46a6a8e8af26cbea262b163bcad onnx/vision_model.onnx
711da56ada0a4aa11c7dd3320df741081a3cae4f0ae1b5e5c6d5b294738d0eb0 onnx/text_model_fp16.onnx
cb9140fae3ac5122c972d37adf83e1248471a38147ad76f8215c8872c6fd8322 tokenizer.json
7c3a247599e741bceba1a3fe0285aea88d1044dc1fad2caa1e48cdd9fd25f630 tokenizer_config.json
LIST
echo "embedding models ok ($dir)"
