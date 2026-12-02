/** Markdown -> the plain text a voice should say, and the paragraph chunks it is read in.
 *  Pure functions, no Orca and no I/O, so the tests are cheap. */

export type TextOptions = { skipCode?: boolean }

const FRONTMATTER = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/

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
  for (const line of markdown.split(/\r?\n/)) {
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

/** What a voice should read: no syntax, no URLs read as letters, no HTML. */
export function plainText(markdown: string, options: TextOptions = {}): string {
  let text = markdown.replace(FRONTMATTER, '')
  text = text.replace(/<!--[\s\S]*?-->/g, '')
  if (options.skipCode !== false) {
    text = dropFences(text)
    text = text.replace(/`([^`\n]+)`/g, '$1')
  }
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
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

/** Paragraphs packed into chunks of at most `max` characters, so a long paragraph starts
 *  speaking after one short synthesis instead of waiting for the whole file. */
export function chunks(markdown: string, max = 420, options: TextOptions = {}): string[] {
  const packed: string[] = []
  let current = ''
  for (const paragraph of paragraphs(markdown, options)) {
    if (!current) {
      current = paragraph
    } else if (current.length + 1 + paragraph.length <= max) {
      current += ` ${paragraph}`
    } else {
      packed.push(current)
      current = paragraph
    }
  }
  if (current) {
    packed.push(current)
  }
  return packed.flatMap((piece) => splitLong(piece, max))
}
