"""Export the depth model behind depth masks (roadmap 4.23) to ONNX: Distill-Any-Depth
Small (MIT, Westlake-AGI-Lab), the architecture of Depth Anything V2 Small, from the
official weights on Hugging Face, pinned by revision and hash.

The result is what `scripts/fetch-depth-models.sh` downloads (by hash): this script is
how it was made, so it can be checked or made again. Input `pixel_values` (1, 3, H, W),
ImageNet-normalised RGB, H and W multiples of 14 (any size: the position embeddings are
interpolated); output `nearness` (1, H, W), relative inverse depth (affine-invariant:
larger is nearer). fp32: on the server's CPU, int8 was slower and fp16 isn't faster.

    python3 -m venv .venv-depth && .venv-depth/bin/pip install torch transformers onnx huggingface_hub
    .venv-depth/bin/python scripts/export-depth-model.py out.onnx

Needs nothing else from the repo; the weights are downloaded into a temporary folder.
The released file was made with torch 2.16.0, transformers 5.27.1, onnx 1.24.0 (two runs, the same bytes),
and matches PyTorch within 2e-4 at 770 px on the short side, aspect ratios 1:1 to 2.1:1.
"""

import hashlib
import sys
import tempfile
from pathlib import Path

import torch
from huggingface_hub import hf_hub_download
from transformers import DepthAnythingForDepthEstimation
from transformers.models.depth_anything import modeling_depth_anything as dam

REPO = "xingyang1/Distill-Any-Depth-Small-hf"
REVISION = "19549fd5fe035af695a10fdcfea28c29662f3446"
FILES = {
    "config.json": None,
    "model.safetensors": "6e8233b90eb00ebe71ee6ebba3a7dc1cfe5b5ac0fe11d45069d19bcb4e4ff660",
}
OPSET = 17


def head_forward(self, hidden_states, patch_height, patch_width):
    """transformers' `DepthAnythingDepthEstimationHead.forward` (5.27), but for the `int()`
    around its resize's size, which froze the example's size into the exported graph."""
    out = self.conv1(hidden_states[self.head_in_index])
    out = torch.nn.functional.interpolate(
        out, (patch_height * self.patch_size, patch_width * self.patch_size), mode="bilinear", align_corners=True
    )
    out = self.activation2(self.conv3(self.activation1(self.conv2(out)))) * self.max_depth
    return out.squeeze(dim=1)


dam.DepthAnythingDepthEstimationHead.forward = head_forward


class Nearness(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, pixel_values):
        return self.model(pixel_values=pixel_values).predicted_depth


def main(out: str) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        for name, sha in FILES.items():
            data = Path(hf_hub_download(REPO, name, revision=REVISION, cache_dir=tmp)).read_bytes()
            if sha and hashlib.sha256(data).hexdigest() != sha:
                sys.exit(f"{name}: unexpected checksum")
            Path(tmp, name).write_bytes(data)
        model = Nearness(DepthAnythingForDepthEstimation.from_pretrained(tmp).eval())
        example = torch.randn(1, 3, 770, 1148)
        torch.onnx.export(
            model,
            (example,),
            out,
            input_names=["pixel_values"],
            output_names=["nearness"],
            dynamic_axes={"pixel_values": {2: "height", 3: "width"}, "nearness": {1: "height", 2: "width"}},
            opset_version=OPSET,
            dynamo=False,
        )
    print(f"{out}: {hashlib.sha256(Path(out).read_bytes()).hexdigest()}")


def output(arg: str) -> str:
    """The output file, which must be in the repository."""
    repository = Path(__file__).resolve().parent.parent
    path = (Path.cwd() / arg).resolve()
    if not path.is_relative_to(repository):
        sys.exit(f"{path} isn't in the repository ({repository})")
    return str(path)


if __name__ == "__main__":
    main(output(sys.argv[1] if len(sys.argv) > 1 else "distill-any-depth-small.onnx"))
