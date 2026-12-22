#!/usr/bin/env bash
# Install the worker's Python 3.12 environment: install.sh <new directory> <amd|nvidia>
# Every download has a pinned version and checksum.
set -euo pipefail
source_dir=$(cd "$(dirname "$0")" && pwd)
case "${2:-}" in
  amd) lock=requirements.txt ;;
  nvidia) lock=requirements-nvidia.txt ;;
  *) echo "Name the GPU: amd or nvidia" >&2; exit 2 ;;
esac
mkdir "$1"
target=$(cd "$1" && pwd)
wheel=ctranslate2-4.8.2-cp312-cp312-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl

python3 -m venv "$target/uv"
"$target/uv/bin/pip" install --quiet "uv==0.14.0"
export UV_PYTHON_INSTALL_DIR="$target/python"
"$target/uv/bin/uv" venv --quiet --python 3.12 "$target/venv"
# The lock leaves out gradio, so install exactly its list and do not resolve again.
"$target/uv/bin/uv" pip install --quiet --python "$target/venv/bin/python" --no-deps --require-hashes \
  --index-strategy unsafe-best-match -r "$source_dir/$lock"

if [ "$2" = amd ]; then
  # CTranslate2 publishes its AMD wheels on its GitHub release, not on PyPI.
  curl --fail --silent --show-error --location --output "$target/ctranslate2.zip" \
    https://github.com/OpenNMT/CTranslate2/releases/download/v4.8.2/rocm-python-wheels-Linux.zip
  echo "b469e765f74ef85fb97bf4fe2347c8c6296dda00d7f5cf20658f23e95004a925  $target/ctranslate2.zip" | sha256sum --check --quiet
  python3 -c 'import sys, zipfile; open(sys.argv[2], "wb").write(zipfile.ZipFile(sys.argv[1]).read("temp-linux/" + sys.argv[3]))' \
    "$target/ctranslate2.zip" "$target/$wheel" "$wheel"
  "$target/uv/bin/uv" pip install --quiet --python "$target/venv/bin/python" --no-deps "$target/$wheel"
  rm -- "$target/ctranslate2.zip" "$target/$wheel"
fi
"$target/venv/bin/python" -c 'import torch, ctranslate2; assert torch.cuda.is_available() and ctranslate2.get_cuda_device_count() == 1'
echo "Installed: $target/venv/bin/python"
