/** Markdown -> the plain text a voice should say, and the chunks it is read in.
 *  Pure functions, no Orca and no I/O, so the tests are cheap. */

export type TextOptions = { skipCode?: boolean }

/** A chunk of speech plus the heading section it belongs to, so "next section" is a jump.
 *  `title` is the heading itself, on the chunk that starts a section, which is what a heading
 *  picker shows. */
export type Chunk = { text: string; section: number; title?: string }

const FRONTMATTER = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/
const HEADING = /^\s{0,3}#{1,6}[ \t]+\S/

/** `lang: es` (or `language: es-MX`) in the frontmatter decides the voice. */
export function frontmatterLang(markdown: string): string | undefined {
  const block = FRONTMATTER.exec(markdown)
  if (!block) {
    return undefined
  }
  const hit = /^[ \t]*(?:lang|language)[ \t]*:[ \t]*['"]?([A-Za-z]{2,3}(?:-[A-Za-z]{2,4})?)['"]?[ \t]*$/m.exec(block[1])
  return hit ? hit[1].toLowerCase() : undefined
}

/** Drops fenced code, keeping the fences' own lines out of the reading. */
function dropFences(markdown: string): string {
  const kept: string[] = []
  let fence: string | null = null
  for (const line of markdown.replace(FRONTMATTER, '').split(/\r?\n/)) {
    const opening = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)
    if (opening) {
      if (fence === null) {
        fence = opening[1][0]
        continue
      }
      if (opening[1][0] === fence) {
        fence = null
        continue
      }
    }
    if (fence === null) {
      kept.push(line)
    }
  }
  return kept.join('\n')
}

const isSeparator = (line: string): boolean =>
  line.includes('-') && /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/.test(line)

const cellsOf = (line: string): string[] =>
  line
    .replace(/^\s*\|/, '')
    .replace(/\|\s*$/, '')
    .split('|')
    .map((cell) => cell.trim())

/** A table read cell by cell is noise. The columns are said once, then each row in turn, so a
 *  row sounds like "Juan, 40" and not "Juan, 40, Ana, 33, Mei, 29" in one breath. The columns
 *  are not announced with a word: "Table:" would be English inside a Spanish document. */
function readTables(text: string): string {
  const lines = text.split(/\r?\n/)
  const out: string[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.includes('|') || i + 1 >= lines.length || !isSeparator(lines[i + 1])) {
      out.push(line)
      continue
    }
    const header = cellsOf(line).filter(Boolean)
    if (header.length) {
      out.push(`${header.join(', ')}.`)
    }
    i += 2
    for (; i < lines.length && lines[i].includes('|') && lines[i].trim(); i += 1) {
      const row = cellsOf(lines[i]).filter(Boolean)
      if (row.length) {
        out.push('', `${row.join(', ')}.`)
      }
    }
    i -= 1
    out.push('')
  }
  return out.join('\n')
}

/** What a voice should read: no syntax, no URLs read as letters, no HTML. */
export function plainText(markdown: string, options: TextOptions = {}): string {
  let text = markdown.replace(FRONTMATTER, '')
  text = text.replace(/<!--[\s\S]*?-->/g, '')
  if (options.skipCode !== false) {
    text = dropFences(text)
    text = text.replace(/`([^`\n]+)`/g, '$1')
  }
  text = readTables(text)
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  // Quarto/Pandoc furniture: heading attributes, callout fences, shortcodes, footnote and
  // citation brackets. None of it is a word anyone wants said out loud.
  text = text.replace(/^(\s{0,3}#{1,6}[ \t]+)(.*?)\s*\{[^}]*\}\s*$/gm, '$1$2')
  text = text.replace(/^\s*:{3,}.*$/gm, '')
  text = text.replace(/\{\{[<%][\s\S]*?[>%]\}\}/g, '')
  text = text.replace(/\[\^[^\]]*\]/g, '')
  text = text.replace(/\[(?:@|-[@])[^\]]*\]/g, '')
  text = text.replace(/^\s{0,3}#{1,6}[ \t]+/gm, '')
  text = text.replace(/^\s{0,3}>[ \t]?/gm, '')
  text = text.replace(/^\s{0,3}(?:[-*+]|\d+[.)])[ \t]+/gm, '')
  text = text.replace(/^\s{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm, '')
  text = text.replace(/^\s*\|?[ \t:|-]+\|[ \t:|-]*$/gm, '')
  text = text.replace(/[ \t]*\|[ \t]*/g, ', ')
  text = text.replace(/\*\*(\S(?:[\s\S]*?\S)?)\*\*/g, '$1')
  text = text.replace(/~~(\S(?:[\s\S]*?\S)?)~~/g, '$1')
  text = text.replace(/(?<!\w)__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1')
  // Underscore emphasis stays inside words: `read_aloud_kokoro` is a name, not italics.
  text = text.replace(/(?<![\w*])\*(?=\S)([\s\S]*?\S)\*(?![\w*])/g, '$1')
  text = text.replace(/(?<!\w)_(?=\S)([\s\S]*?\S)_(?!\w)/g, '$1')
  text = text.replace(/<[^>]+>/g, '')
  return text
}

export function paragraphs(markdown: string, options: TextOptions = {}): string[] {
  return plainText(markdown, options)
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

function splitSentences(paragraph: string): string[] {
  return paragraph.match(/[^.!?…]+[.!?…]+["')\]]*\s*|[^.!?…]+$/g) ?? [paragraph]
}

function hardSplit(text: string, max: number): string[] {
  const pieces: string[] = []
  for (let at = 0; at < text.length; at += max) {
    pieces.push(text.slice(at, at + max))
  }
  return pieces
}

function splitLong(paragraph: string, max: number): string[] {
  if (paragraph.length <= max) {
    return [paragraph]
  }
  const chunks: string[] = []
  let current = ''
  for (const sentence of splitSentences(paragraph)) {
    const text = sentence.trim()
    if (!text) {
      continue
    }
    if (!current) {
      current = text
    } else if (current.length + 1 + text.length <= max) {
      current += ` ${text}`
    } else {
      chunks.push(current)
      current = text
    }
  }
  if (current) {
    chunks.push(current)
  }
  return chunks.flatMap((chunk) => (chunk.length <= max ? [chunk] : hardSplit(chunk, max)))
}

/** The markdown split at its headings: the first section is everything before the first one. The
 *  heading is kept apart from its body so it can be its own chunk: a section jump then lands on
 *  the title, and the view does not show a title glued to the first sentence. */
function segments(markdown: string): { heading: string | null; body: string; section: number }[] {
  // Frontmatter goes first: its YAML comments start with `#` and would otherwise be read as the
  // document's first headings (`# 'glossary' alimenta el filtro...` is a note to Quarto, not a title).
  const out: { heading: string | null; body: string; section: number }[] = []
  let section = 0
  let heading: string | null = null
  let buffer: string[] = []
  const flush = (): void => {
    if (buffer.length || heading) {
      out.push({ heading, body: buffer.join('\n'), section })
      buffer = []
      heading = null
    }
  }
  for (const line of markdown.replace(FRONTMATTER, '').split(/\r?\n/)) {
    if (HEADING.test(line)) {
      flush()
      section += 1
      heading = line
    } else {
      buffer.push(line)
    }
  }
  flush()
  return out
}

/** Paragraphs packed into chunks of at most `max` characters, each tagged with its section. */
export function chunkParts(markdown: string, max = 420, options: TextOptions = {}): Chunk[] {
  const packed: Chunk[] = []
  let current: Chunk | null = null
  for (const segment of segments(markdown)) {
    if (segment.heading) {
      const title = paragraphs(segment.heading, options).join(' ').trim()
      if (title) {
        if (current) {
          packed.push(current)
        }
        packed.push({ text: title, section: segment.section, title })
        current = null
      }
    }
    for (const paragraph of paragraphs(segment.body, options)) {
      if (current && current.section === segment.section && current.text.length + 1 + paragraph.length <= max) {
        current.text += ` ${paragraph}`
      } else {
        if (current) {
          packed.push(current)
        }
        current = { text: paragraph, section: segment.section }
      }
    }
  }
  if (current) {
    packed.push(current)
  }
  return packed.flatMap((chunk) =>
    splitLong(chunk.text, max).map((text, index) => ({
      text,
      section: chunk.section,
      // The heading names one chunk, and that chunk is never split: it is short by nature.
      title: index === 0 ? chunk.title : undefined,
    })),
  )
}

/** Paragraphs packed into chunks of at most `max` characters, so a long paragraph starts
 *  speaking after one short synthesis instead of waiting for the whole file. */
export function chunks(markdown: string, max = 420, options: TextOptions = {}): string[] {
  return chunkParts(markdown, max, options).map((chunk) => chunk.text)
}

const SPANISH = new Set(
  'el la los las un una unos unas de del que y o en es son por para con sin no se su sus al como más pero este esta estos estas muy también hasta desde entre cuando donde porque hay ser está están fue era lo le les me te nos ya si todo todos toda tiene tienen puede hacer sobre cada otro otra nada algo quien quienes cual cuales mismo misma'.split(
    ' ',
  ),
)
const ENGLISH = new Set(
  'the and of to in is are that it for with as was were on be this these have has had from not but they you we at by or an which there their what when where because can will would should about into than then so if do does did its our your my he she his her them us all any some more other such only own same very just also'.split(
    ' ',
  ),
)

/** Which language a document is in, judged from the words a reader actually sees. Cheap and
 *  local: enough to stop Spanish prose from being read by an English voice, and it gives up
 *  (undefined) rather than guessing when the evidence is thin. */
export function detectLang(text: string): string | undefined {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? []
  if (words.length < 6) {
    return undefined
  }
  const share = (dictionary: Set<string>): number => {
    let hits = 0
    for (const word of words) {
      if (dictionary.has(word)) {
        hits += 1
      }
    }
    return hits / words.length
  }
  const accents = (text.match(/[ñáéíóúü¿¡]/gi) ?? []).length / words.length
  const es = share(SPANISH) + accents * 0.5
  const en = share(ENGLISH)
  const margin = 1.2
  if (es >= 0.06 && es > en * margin) {
    return 'es'
  }
  if (en >= 0.06 && en > es * margin) {
    return 'en'
  }
  return undefined
}

/** Splits text into pieces of at most `max` bytes of UTF-8 without cutting a character in half.
 *  Orca refuses any single plugin message over 65 KB, and a chapter of a thesis is bigger than
 *  that, so the view sends the document in pieces and the worker joins them. */
export function splitUtf8(text: string, max: number): string[] {
  const encoder = new TextEncoder()
  const pieces: string[] = []
  let piece = ''
  let bytes = 0
  for (const character of text) {
    const size = encoder.encode(character).length
    if (bytes + size > max && piece.length > 0) {
      pieces.push(piece)
      piece = ''
      bytes = 0
    }
    piece += character
    bytes += size
  }
  pieces.push(piece)
  return pieces
}
