# Read Aloud for Orca

Listens to the markdown or Quarto file you are editing. Open a file, pick **Listen** next to
*Source*, and press play: the file is read to you paragraph by paragraph, with pause, resume and
section jumps, from a button in Orca's status bar or with a keyboard shortcut.

Markdown, Quarto (`.qmd`, `.rmd`), MDX and plain text all work.

The view is a split: the file on the left, editable, and the transport on the right with the whole
chunk being spoken, word for word. So the way it is actually used works — listen, pause, type a
note in the paragraph you are hearing, play on.

It is an Orca plugin: a custom editor view plus a small Node worker. Nothing leaves the machine
unless you choose the Edge engine.

Everything runs locally by default: the model, the audio, and the text. There is no account, no
telemetry, and no network call in the default setup.

## Requirements

- Orca `1.4.248` or newer
- `mpv` (playback, and the way pause is real)
- `uv` and `python3.12` — only for the Kokoro engine
- `python3` with PyGObject — only for dictation ducking (see below)

Omarchy, and most desktops that already have a dictation app, have all of this.

## Install

```bash
git clone https://github.com/Ehesh/orca-read-aloud ~/src/orca-read-aloud
cd ~/src/orca-read-aloud
bash scripts/install-kokoro.sh     # once: Python 3.12 venv + Kokoro model + wrapper
orca plugin dev load .             # or `orca plugin install .` for a copy Orca owns
```

The first command downloads about 116 MB (the int8 Kokoro model and its voices) into
`~/.local/share/read-aloud`. It needs `uv` and `mpv`; both are in Omarchy already.

Then, in a `.md` or `.qmd` file, click **Listen** in the view switcher (the same place *Source*
lives), and press **Play**.

## Reading it

| Where | What |
| --- | --- |
| The Listen view | Play/pause, paragraph arrows, restart, stop, speed, heading picker, unload |
| Status bar | `«` ▷ `3/17` `»`: back a paragraph, play or pause, forward a paragraph |
| `Mod+Alt+R` | Play / pause |
| `Mod+Alt+Shift+R` | Stop |
| `Mod+Alt+→` / `Mod+Alt+←` | Next / previous paragraph |
| `Mod+Alt+.` / `Mod+Alt+,` | Next / previous section |
| `Mod+Alt+Backspace` | Unload the document |
| `Space` | Play / pause while the Listen view has focus |
| `Alt+→` / `Alt+←` | Next / previous paragraph in the view |

## Speed and getting into the middle

A 400-chunk chapter is not something you scroll to. The view has two pickers under the transport:

- **Speed** — `0.75×` to `2×`. mpv time-stretches the audio it already has, so changing it
  mid-sentence is instant, keeps the pitch, and does not throw the paragraph away. The settings'
  *Speed* is where each session starts; the picker changes it for as long as Orca runs.
- **The heading list** — every heading in the document with the chunk it starts at. Pick one and
  the reading head moves there: from idle it stays idle, so choosing a place and pressing play are
  two separate decisions. With no headings the list offers the start of the file, so it is never
  empty.

The `«` and `»` in the status bar (and `Mod+Alt+←/→`) step one paragraph at a time, which
is what you want once you are close.

## Letting go of a file

Closing the tab does not empty the worker, and it should not: the audio lives there, which is why
switching to *Source* mid-sentence keeps playing. The words stay loaded until one of these:

- the **×** button in the view, next to Stop;
- `Mod+Alt+Backspace`;
- **Read Aloud: Unload the document** in Settings → Keybindings, under *Plugins*, where every
  command this plugin contributes can be bound to a key.

After that the status bar says `Read`, the counter is gone, and play has nothing to start. Stop is
different on purpose: it stops the voice and keeps the place, so a note can be typed and reading
resumed a minute later.

## From Orca's own editor (the rich one too)

A plugin cannot put a button inside Orca's built-in editor, and it cannot read that editor's buffer:
Orca keeps it to itself. What it can do is hear **saves**. So `Ctrl+Alt+R` also works with the rich
editor in front and no Listen tab open:

1. Save the file once (`Ctrl+S`). The save hook hands over its path and text.
2. From then on that file is what the keys read — off the disk, every time you press play, so an
   edit you made a second ago is the thing you hear. The status bar tooltip names it.

Orca's own autosave does not go through the hook, which is why the first `Ctrl+S` matters; after
that, autosave and your typing are picked up from the file itself. Turn the setting **Follow the
file you save** off if you only ever want the Listen view to decide.

The audio lives in the plugin's worker, so switching back to *Source* to edit, or closing the view,
does not stop it; `Mod+Alt+R` then plays or pauses from wherever the status bar says it is. Edits
made in the Listen view are edits to the file, and reading carries on from the paragraph it is on
rather than starting again.

**Tables** are not read cell by cell: the columns are said once, then each row on its own, so a row
sounds like *"Juan, 40, Puebla"* instead of every cell running into one breath.

**Sections** are the file's headings, read as their own line: `Mod+Alt+.` jumps to the start of the
next one, mid-sentence if you want, and `Mod+Alt+,` goes back. The heading picker jumps anywhere.

**The voice follows the text.** In order:

1. `lang:` in the frontmatter, because the author said so:

   ```markdown
   ---
   lang: es
   ---
   ```

2. the words themselves, when they are clearly Spanish or English (the view shows `ES · AUTO` when
   it decided by itself) — a Spanish `.qmd` with no frontmatter is not read by an English voice;
3. the default language from settings, when the text is too short or too mixed to call.

Turn the middle step off with *Detect the language from the text* if you would rather always use
the setting.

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
language, starting speed, custom command, skip code blocks, follow the file you save.

## Dictation ducks it

Superwhisper (and anything else that pauses "background audio") asks the session bus over MPRIS,
and mpv does not answer: a browser tab does, which is why dictation stops a YouTube video and used
to talk right over this. So the worker owns a small MPRIS player of its own,
`org.mpris.MediaPlayer2.ReadAloud`, served by `scripts/mpris-bridge.py`:

- start dictating → the player is told to pause → the reader pauses (the audio is mpv, paused
  mid-chunk, not stopped)
- stop dictating → it is told to play → reading carries on from the same sentence

It needs `python3` with PyGObject (`gi`) and a session bus, both of which a desktop with a working
dictation app already has. If either is missing the bridge says so once in `orca plugin logs` and
reading still works — it just will not duck.

## How it works

```
Listen view (sandboxed frame)  --document text, in <=48 KB pieces-->  worker (Node)
                                                    |  markdown -> plain text -> ~420-char chunks
                                                    |  engine command -> wav (prefetched one ahead)
                                                    |  mpv --input-ipc-server -> speakers
                                                    |  MPRIS player -> dictation apps can pause it
status bar + keybindings  <---- state ---   worker
```

Orca refuses any single plugin message over 65 KB, so the view sends the document in pieces and the
worker joins them; that is what lets a whole thesis chapter be read from inside Orca.

- `src/text.ts` — markdown to speakable text, tables to rows, chunks tagged with their section,
  and the language guess (pure, tested)
- `src/engine.ts` — engine presets as templates, quoting, stderr surfaced as a notification
- `src/player.ts` — mpv over its JSON IPC socket, which is what makes pause real
- `src/worker.ts` — the reader state machine; owns the audio so views can come and go
- `src/editor.ts` — the Listen view
- `src/mpris.ts` + `scripts/mpris-bridge.py` — the MPRIS player dictation apps pause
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
- The voice is chosen once per document, not per sentence: an English article quoting Spanish is
  read entirely in one voice. `TODO.md` has the shape of the fix.
- The rich editor's unsaved buffer is invisible to plugins, so the shortcuts read the file from
  disk. Save once with `Ctrl+S` and autosave takes it from there.

## License

MIT — see [LICENSE](LICENSE). Do what you like with it.

Kokoro's model and voices are downloaded separately by `scripts/install-kokoro.sh` and are not
part of this repository; they are Apache-2.0, from
[kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx).
