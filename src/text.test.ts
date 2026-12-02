import { assert, describe, test } from 'orca/testing'
import { chunks, frontmatterLang, paragraphs, plainText } from './text'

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
})

describe('frontmatterLang', () => {
  test('reads lang and language, and ignores everything else', () => {
    assert.equal(frontmatterLang('---\nlang: es\n---\nx'), 'es')
    assert.equal(frontmatterLang('---\nlanguage: en-GB\n---\nx'), 'en-gb')
    assert.equal(frontmatterLang('---\ntitle: x\n---\n'), undefined)
    assert.equal(frontmatterLang('no frontmatter'), undefined)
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
