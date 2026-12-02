#!/usr/bin/env bash
# Installs the Kokoro engine Read Aloud uses by default: a Python 3.12 venv, the int8 model and
# its voices, and a `read-aloud-kokoro` wrapper on PATH. Safe to run again.
set -euo pipefail

ROOT="${READ_ALOUD_HOME:-$HOME/.local/share/read-aloud}"
BIN="${READ_ALOUD_BIN:-$HOME/.local/bin}"
MODELS="$ROOT/models"
BASE="https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

say() { printf '%s\n' "$*"; }

command -v uv >/dev/null || {
  say "uv is needed (it fetches Python 3.12 without touching the system one):"
  say "  curl -LsSf https://astral.sh/uv/install.sh | sh"
  exit 1
}
command -v mpv >/dev/null || say "warning: mpv is not installed, and it is what plays the audio."

mkdir -p "$MODELS" "$BIN"

if [ ! -x "$ROOT/venv/bin/python" ]; then
  say "creating a Python 3.12 environment in $ROOT/venv"
  uv venv --python 3.12 "$ROOT/venv"
fi

say "installing kokoro-onnx"
uv pip install --python "$ROOT/venv/bin/python" --quiet kokoro-onnx onnxruntime

for file in kokoro-v1.0.int8.onnx voices-v1.0.bin; do
  if [ -s "$MODELS/$file" ]; then
    say "have $file"
  else
    say "downloading $file"
    curl -fL --progress-bar "$BASE/$file" -o "$MODELS/$file.part"
    mv "$MODELS/$file.part" "$MODELS/$file"
  fi
done

install -m 755 "$HERE/../engines/kokoro.py" "$ROOT/kokoro.py"
cat >"$BIN/read-aloud-kokoro" <<WRAPPER
#!/bin/sh
exec "$ROOT/venv/bin/python" "$ROOT/kokoro.py" "\$@"
WRAPPER
chmod +x "$BIN/read-aloud-kokoro"

say "checking the engine"
"$BIN/read-aloud-kokoro" --check

case ":$PATH:" in
  *":$BIN:"*) ;;
  *) say "note: $BIN is not on PATH; Read Aloud still calls it by its full path." ;;
esac

say ""
say "Done. In Orca: Settings -> Plugins -> Read Aloud, engine Kokoro (default)."
say "Open a .md file and pick the Listen view next to Source."
