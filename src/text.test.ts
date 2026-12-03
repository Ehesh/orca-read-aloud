import { assert, describe, test } from 'orca/testing'
import { chunkParts, chunks, detectLang, frontmatterLang, paragraphs, plainText, splitUtf8 } from './text'

describe('plainText', () => {
  test('drops frontmatter, syntax and links but keeps the words', () => {
    const text = plainText('---\nlang: es\ntitle: Hola\n---\n\n# Título\n\nUn **fuerte** [enlace](https://example.com) y `código`.\n')
    assert.equal(text.includes('lang: es'), false)
    assert.equal(text.includes('https://example.com'), false)
    assert.equal(text.includes('**'), false)
    assert.equal(text.includes('Título'), true)
    assert.equal(text.includes('enlace'), true)
  })

  test('skips fenced code, and can keep it', () => {
    const markdown = 'Before\n\n```js\nconst x = 1\n```\n\nAfter'
    assert.equal(plainText(markdown).includes('const x'), false)
    assert.equal(plainText(markdown, { skipCode: false }).includes('const x'), true)
  })

  test('leaves underscores inside words alone', () => {
    assert.equal(plainText('read_aloud_kokoro is a name').trim(), 'read_aloud_kokoro is a name')
    assert.equal(plainText('_this_ is emphasis').trim(), 'this is emphasis')
  })

  test('turns table pipes and list markers into speech, not symbols', () => {
    const text = plainText('- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |')
    assert.equal(text.includes('-'), false)
    assert.equal(text.includes('|'), false)
  })

  test('says a table column by column, one row at a time', () => {
    const table = '| Nombre | Edad |\n| --- | ---: |\n| Juan | 40 |\n| Ana | 33 |'
    const text = plainText(table)
    assert.equal(text.includes('Nombre, Edad.'), true)
    assert.equal(text.includes('Juan, 40.'), true)
    assert.equal(text.includes('Ana, 33.'), true)
    // Each row is its own paragraph, so a row is never glued onto the next one.
    assert.equal(paragraphs(table).includes('Juan, 40.'), true)
  })

  test('a table inside a document does not swallow the text around it', () => {
    const markdown = 'Antes.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nDespués.'
    const text = plainText(markdown)
    assert.equal(text.includes('Antes.'), true)
    assert.equal(text.includes('Después.'), true)
    assert.equal(text.includes('1, 2.'), true)
  })
})

describe('frontmatterLang', () => {
  test('reads lang and language, and ignores everything else', () => {
    assert.equal(frontmatterLang('---\nlang: es\n---\nx'), 'es')
    assert.equal(frontmatterLang('---\nlanguage: en-GB\n---\nx'), 'en-gb')
    assert.equal(frontmatterLang('---\ntitle: x\n---\n'), undefined)
    assert.equal(frontmatterLang('no frontmatter'), undefined)
  })
})

describe('detectLang', () => {
  test('hears Spanish without a frontmatter', () => {
    assert.equal(
      detectLang('El perro de mi vecino corre por el parque y no se detiene nunca, porque siempre tiene mucha energía.'),
      'es',
    )
  })

  test('hears English without a frontmatter', () => {
    assert.equal(
      detectLang('The quick brown fox jumps over the lazy dog and then it runs into the forest because it is happy.'),
      'en',
    )
  })

  test('gives up on short or ambiguous text instead of guessing', () => {
    assert.equal(detectLang('Hello.'), undefined)
    assert.equal(detectLang('ok'), undefined)
    assert.equal(detectLang(''), undefined)
  })

  test('accented Spanish wins even with few stopwords', () => {
    assert.equal(detectLang('¿Dónde está la niña? ¡Qué frío hace aquí, señor!'), 'es')
  })
})

describe('chunkParts', () => {
  test('the heading names its section, and only the heading chunk carries it', () => {
    const parts = chunkParts('# Uno\n\nPrimera.\n\n# Dos\n\nSegunda.')
    assert.equal(parts[0].title, 'Uno')
    assert.equal(parts[1].title, undefined)
    assert.equal(parts[2].title, 'Dos')
    assert.equal(parts[0].section, parts[1].section)
    assert.notEqual(parts[1].section, parts[2].section)
  })

  test('tags each chunk with the heading section it belongs to', () => {
    const markdown = '# Uno\n\nPrimera.\n\n# Dos\n\nSegunda.\n\n# Tres\n\nTercera.'
    const parts = chunkParts(markdown)
    assert.deepEqual(
      parts.map((part) => part.text),
      ['Uno', 'Primera.', 'Dos', 'Segunda.', 'Tres', 'Tercera.'],
    )
    assert.deepEqual(
      parts.map((part) => part.section),
      [1, 1, 2, 2, 3, 3],
    )
  })

  test('never packs two sections into one chunk', () => {
    const parts = chunkParts('# A\n\nshort\n\n# B\n\nshort', 420)
    assert.deepEqual(
      parts.map((part) => part.text),
      ['A', 'short', 'B', 'short'],
    )
  })
})

describe('chunks', () => {
  test('packs paragraphs and never exceeds the limit', () => {
    const markdown = ['# One', 'A short paragraph.', 'Another short one.', 'x '.repeat(400)].join('\n\n')
    const parts = chunks(markdown, 120)
    assert.equal(parts.length > 1, true)
    for (const part of parts) {
      assert.equal(part.length <= 120, true, `too long: ${part.length}`)
    }
  })

  test('splits a long paragraph at sentence ends, not mid-word', () => {
    const sentence = 'This is a sentence that ends properly. '
    const parts = chunks(sentence.repeat(12), 100)
    for (const part of parts) {
      assert.equal(part.length <= 100, true)
      assert.equal(part.trim().endsWith('.'), true, `cut mid-sentence: ${part.slice(-12)}`)
    }
  })

  test('an empty or syntax-only file has nothing to read', () => {
    assert.deepEqual(chunks(''), [])
    assert.deepEqual(chunks('```\nonly code\n```'), [])
    assert.deepEqual(paragraphs('   \n\n\t'), [])
  })
})

test('frontmatter is not read as headings and prose', () => {
  const doc = ['---', 'title: "Marco teórico"', "# a note to quarto", 'format: docx', '', '---', '', '# Title', '', 'Body text here.'].join('\n')
  const parts = chunkParts(doc, 420)
  assert.equal(parts[0].text, 'Title')
  assert.ok(!parts.some((part) => /quarto|title:/.test(part.text)))
})

test('quarto furniture is not spoken', () => {
  const doc = [
    '# Cómo leer {.unnumbered}',
    '',
    'Texto con una nota[^1] y una cita [@smith2020, 12].',
    '',
    '::: {.callout-note}',
    'Dentro del callout.',
    ':::',
    '',
    '{{< include parte2.qmd >}}',
    '',
    '[^1]: La nota.',
  ].join('\n')
  const said = plainText(doc)
  assert.ok(!/\{|\.unnumbered|:::|\{\{|\[\^|@smith/.test(said), said)
  assert.match(said, /Cómo leer/)
  assert.match(said, /Texto con una nota y una cita/)
  assert.match(said, /Dentro del callout/)
})

describe('splitUtf8', () => {
  test('cuts only between characters, never inside one', () => {
    const text = 'ñandú '.repeat(9000)
    const pieces = splitUtf8(text, 48_000)
    assert.ok(pieces.length > 1, `expected several pieces, got ${pieces.length}`)
    for (const piece of pieces) {
      assert.ok(new TextEncoder().encode(piece).length <= 48_000)
    }
    assert.equal(pieces.join(''), text)
  })

  test('keeps an empty document a single piece, so the worker still hears about it', () => {
    assert.deepEqual(splitUtf8('', 48_000), [''])
  })

  test('splits a real chapter into a handful of pieces that rejoin exactly', () => {
    const paragraph = 'La cocina tradicional michoacana se sostiene en el maíz y en el fuego, dice el texto. '
    const chapter = paragraph.repeat(2000)
    const pieces = splitUtf8(chapter, 48_000)
    assert.ok(pieces.length >= 4 && pieces.length <= 6, `got ${pieces.length} pieces`)
    assert.equal(pieces.join(''), chapter)
  })
})
