# To do

## The file the rich editor is showing, without pressing Ctrl+S

Orca's own editor keeps its buffer to itself and autosaves without going through a hook, so the
only way Read Aloud learns which file to read is an explicit save (`editor.save.before` gives the
path and the text). Two ways out, both outside this plugin:

- **An editor read API** in Orca: ask for the focused editor's document, or a `editor.active` hook
  that fires on autosave too. That is the real fix — one line here, no typing needed from the
  person. Worth filing as a feature request.
- **A path picker** in a panel, remembering the paths you choose. Works today with no Orca change,
  but it is a file dialog where a keystroke should be.

## Mixed-language documents

Right now the voice is chosen once per document: frontmatter `lang:`, else detection, else the
setting. That is wrong for linguistics work — an English article quoting Spanish, or a Spanish
paragraph inside an English paper, is read entirely in one voice.

What it needs:

- **Language per chunk, not per document.** The chunker already knows section and offset; the
  detector only needs to be applied to a much smaller window than the whole file. That part is
  cheap.
- **The hard part is span-level switching inside a sentence.** A voice is chosen at synthesis time
  and the audio is one wav per chunk, so switching mid-chunk means splitting the chunk at the
  language boundary and synthesising two wavs back to back. Doable, but it costs a gap in the
  audio between spans.
- **Explicit markup, optionally.** Something the author writes, e.g. `[es]…[/es]` or a Pandoc
  `lang` span, so the author's intent beats a heuristic. Only worth it if inference proves too
  noisy on real documents.

Not started. The current frontmatter + detection is the stop gap.

## Also worth a look

- Scroll the left pane to the chunk being spoken, and highlight it. Needs the chunker to carry
  source offsets (it strips markdown, so the speaking text is not findable in the file by search).
- Word-level highlight in the left pane (needs per-word timings from the engine; Kokoro does not
  give them).
- Per-document voice override in the view (a small picker) instead of only frontmatter.
