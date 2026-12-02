# Read Aloud for Orca

Listens to the markdown file you are editing. Open a file, pick **Listen** next to *Source*, and
press play: the file is read to you paragraph by paragraph, with pause and resume, from a button in
Orca's status bar or with a keyboard shortcut.

It is an Orca plugin: a custom editor view plus a small Node worker. Nothing leaves the machine
unless you choose the Edge engine.

## Install

```bash
git clone <this repo> ~/src/orca-read-aloud
cd ~/src/orca-read-aloud
bash scripts/install-kokoro.sh     # once: Python 3.12 venv + Kokoro model + wrapper
orca plugin dev load .             # or `orca plugin install .` for a copy Orca owns
```

The first command downloads about 116 MB (the int8 Kokoro model and its voices) into
`~/.local/share/read-aloud`. It needs `uv` and `mpv`; both are in Omarchy already.

Then, in a `.md` file, click **Listen** in the view switcher (the same place *Source* lives), and
press **Play**.

## Reading it

| Where | What |
| --- | --- |
| The Listen view | Play/pause, restart, stop, progress, and the paragraph being read |
| Status bar | `Read` → `3/17`, click to play or pause from anywhere |
| `Mod+Alt+R` | Play / pause |
| `Mod+Alt+Shift+R` | Stop |
| `Space` | Play / pause while the Listen view has focus |

The audio lives in the plugin's worker, so switching back to *Source* to edit, or closing the view,
does not stop it. Edit while it reads and it carries on from the paragraph it is on.

The language comes from the file's frontmatter, so one document can be Spanish and the next English:

```markdown
---
lang: es
---
```

Without it, the default language from settings is used.

## Voices

Kokoro is the default: local, fast on CPU (2–5× faster than real time here), and it speaks both
English and Spanish properly. Voices are `af_heart`, `am_michael`, `bf_emma`, `em_alex`, `ef_dora`
and friends — English voices start with `a`/`b`, Spanish with `e`.

The engine is a swappable command, so anything that turns a text file into a wav works:

| Engine | Needs | Notes |
| --- | --- | --- |
| Kokoro | `scripts/install-kokoro.sh` | Default. Best quality/effort ratio, English + Spanish |
| Piper | `piper` + a `.onnx` voice | Fast, light; Spanish voices are weaker |
| espeak-ng | `espeak-ng` | Instant, robotic, every language |
| Edge TTS | `edge-tts` | Microsoft's cloud voices: best Spanish, needs network |
| Custom | your command | Any local model, any HTTP API wrapper |

A custom engine is a shell command with placeholders:

```
my-tts --voice {voice} --lang {lang} --speed {speed} --in {in} --out {out}
```

`{in}` is the text file, `{out}` the wav to write. Voices and languages come from settings, so the
same settings drive every engine.

## Settings

Settings → Plugins → Read Aloud: engine, Kokoro command, English voice, Spanish voice, default
language, speed, custom command, skip code blocks.

## How it works

```
Listen view (sandboxed frame)  --document text-->  worker (Node)
                                                    |  markdown -> plain text -> ~420-char chunks
                                                    |  engine command -> wav (prefetched one ahead)
                                                    |  mpv --input-ipc-server -> speakers
status bar + keybindings  <---- state ---   worker
```

- `src/text.ts` — markdown to speakable text and chunks (pure, tested)
- `src/engine.ts` — engine presets as templates, quoting, stderr surfaced as a notification
- `src/player.ts` — mpv over its JSON IPC socket, which is what makes pause real
- `src/worker.ts` — the reader state machine; owns the audio so views can come and go
- `src/editor.ts` — the Listen view
- `engines/kokoro.py` — the Kokoro wrapper the default engine calls

## Development

```bash
npm install          # typescript + node types, for the typecheck only
npm run typecheck
npm test             # orca plugin test .  (no model, no audio needed: fake engine)
orca plugin validate .
orca plugin check .
```

`node_modules` is not part of the plugin: load it with `orca plugin dev load .`, and install a
release from a clean clone.

## Limits

- One document is read at a time: the newest Listen view wins.
- Audio is synthesised per chunk, so the very first chunk waits for the model to load (~2–4 s).
- Pause holds the current chunk; the next one is synthesised when you resume.
