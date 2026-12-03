import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import { chunks } from './text'
import * as worker from './worker'

// No MPRIS in a test run: the bus name belongs to the plugin the person is actually using.
process.env.READ_ALOUD_NO_MEDIA_SESSION = '1'

/** The worker is mounted with a fake engine, so no model and no audio device are needed. */
const mount = (settings: Record<string, string | number | boolean> = {}) =>
  mountWorker(worker, {
    // The manifest's contributes.hooks, spelled out: the test kit does not read the manifest here.
    hooks: ['editor.save.before'],
    host: mockHost({
      settings: { engine: 'custom', engineCommand: 'true', voiceEnglish: 'af_heart', ...settings },
    }),
  })

const article = ['# A title', 'First paragraph here.', 'A second one, a bit longer than the first.', '```\ncode()\n```', 'The end.'].join('\n\n')

/** A file in a throwaway folder, so the disk path can be tested without Orca. */
const withFile = async (name: string, text: string, run: (path: string) => Promise<void>) => {
  const dir = await mkdtemp(join(tmpdir(), 'read-aloud-test-'))
  const path = join(dir, name)
  await writeFile(path, text)
  try {
    await run(path)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('the reader', () => {
  test('counts the same chunks the text splitter makes', async () => {
    const orca = await mount()
    const state = await orca.request('readAloud.doc', { text: article })
    assert.equal(state.status, 'idle')
    assert.equal(state.total, chunks(article, 420).length)
    assert.equal(state.index, 0)
    await orca.deactivate()
  })

  test('a document arriving in pieces is joined back into one', async () => {
    const orca = await mount()
    const middle = Math.floor(article.length / 2)
    const first = await orca.request('readAloud.docPart', {
      id: 'a',
      part: 0,
      of: 2,
      text: article.slice(0, middle),
    })
    assert.equal(first.total, 0, 'half a document is not read')
    const whole = await orca.request('readAloud.docPart', {
      id: 'a',
      part: 1,
      of: 2,
      text: article.slice(middle),
    })
    assert.equal(whole.total, chunks(article, 420).length)
    await orca.deactivate()
  })

  test('a newer upload abandons the half it replaced', async () => {
    const orca = await mount()
    await orca.request('readAloud.docPart', { id: 'a', part: 0, of: 2, text: 'Viejo.' })
    await orca.request('readAloud.docPart', { id: 'b', part: 0, of: 1, text: 'Nuevo texto.' })
    const state = await orca.request('readAloud.state')
    assert.equal(state.total, 1)
    await orca.deactivate()
  })

  test('reads the language from the frontmatter, and Spanish picks the Spanish voice', async () => {    const orca = await mount()
    const spanish = await orca.request('readAloud.doc', { text: '---\nlang: es\n---\n\nHola.' })
    assert.equal(spanish.lang, 'es')
    const plain = await orca.request('readAloud.doc', { text: 'Hello.' })
    assert.equal(plain.lang, 'en')
    await orca.deactivate()
  })

  test('a Spanish document with no frontmatter is read with the Spanish voice', async () => {
    const orca = await mount()
    const state = await orca.request('readAloud.doc', {
      text: 'El perro de mi vecino corre por el parque y no se detiene nunca, porque siempre tiene mucha energia.',
    })
    assert.equal(state.lang, 'es')
    assert.equal(state.langSource, 'detected')
    await orca.deactivate()
  })

  test('the frontmatter beats the detection, and the setting is the last resort', async () => {
    const orca = await mount()
    const declared = await orca.request('readAloud.doc', {
      text: '---\nlang: en\n---\n\nEl perro de mi vecino corre por el parque y no se detiene nunca, porque siempre tiene mucha energia.',
    })
    assert.equal(declared.lang, 'en')
    assert.equal(declared.langSource, 'frontmatter')
    const unknown = await orca.request('readAloud.doc', { text: 'Hola.' })
    assert.equal(unknown.langSource, 'default')
    await orca.deactivate()
  })

  test('jumps to the next and previous section', async () => {
    const orca = await mount()
    await orca.request('readAloud.doc', { text: '# Uno\n\nPrimera.\n\n# Dos\n\nSegunda.\n\n# Tres\n\nTercera.' })
    assert.equal((await orca.request('readAloud.control', { action: 'next-section' })).index, 2)
    assert.equal((await orca.request('readAloud.control', { action: 'next-section' })).index, 4)
    // There is no fourth section: the head stays where it is.
    assert.equal((await orca.request('readAloud.control', { action: 'next-section' })).index, 4)
    assert.equal((await orca.request('readAloud.control', { action: 'prev-section' })).index, 2)
    await orca.deactivate()
  })

  test('skips code blocks the settings say to skip, and reads them when it does not', async () => {
    const skipping = await mount({ skipCode: true })
    assert.equal((await skipping.request('readAloud.doc', { text: '```\nonly code()\n```' })).total, 0)
    await skipping.deactivate()
    const keeping = await mount({ skipCode: false })
    assert.equal((await keeping.request('readAloud.doc', { text: '```\nonly code()\n```' })).total, 1)
    await keeping.deactivate()
  })

  test('play with nothing to read reports it instead of starting a reader', async () => {
    const orca = await mount()
    await orca.request('readAloud.doc', { text: '   ' })
    const state = await orca.request('readAloud.control', { action: 'play' })
    assert.equal(state.status, 'idle')
    assert.equal(state.error?.includes('nothing to read'), true)
    const notified = orca.host.callsOf('notifications.show')
    assert.equal(notified.length, 1)
    await orca.deactivate()
  })

  test('stop and pause are harmless before anything plays', async () => {
    const orca = await mount()
    assert.equal((await orca.request('readAloud.control', { action: 'stop' })).status, 'idle')
    assert.equal((await orca.request('readAloud.control', { action: 'pause' })).status, 'idle')
    await orca.deactivate()
  })

  test('a save in Orca names the file, and play reads it off the disk', async () => {
    await withFile('notes.md', '# One\n\nFirst para.\n\n# Two\n\nSecond para.', async (path) => {
      const orca = await mount()
      const text = '# One\n\nFirst para.\n\n# Two\n\nSecond para.'
      const saved = await orca.hooks.fire('editor.save.before', { workspaceId: null, path, languageId: 'markdown', text })
      assert.equal(saved.kind, 'continue')
      const state = await orca.request('readAloud.state')
      assert.equal(state.total, chunks(text, 420).length)
      assert.equal(state.file, path)
      await orca.deactivate()
    })
  })

  test('a file edited since it was named is read as it is now, not as it was saved', async () => {
    await withFile('paper.qmd', 'Old first line.', async (path) => {
      const orca = await mount()
      await orca.hooks.fire('editor.save.before', { workspaceId: null, path, text: 'Old first line.' })
      assert.equal((await orca.request('readAloud.state')).total, 1)
      // What the rich editor wrote without an explicit save, or another program's edit.
      await writeFile(path, '# Uno\n\nPrimera linea nueva.\n\n# Dos\n\nSegunda linea nueva.')
      // A jump re-reads the file first, so it lands in the text on disk, not the text saved earlier.
      const state = await orca.request('readAloud.control', { action: 'next-section' })
      assert.equal(state.total, 4)
      assert.equal(state.speaking, 'Dos')
      await orca.deactivate()
    })
  })

  test('saving a file Orca cannot read as prose is not followed', async () => {
    await withFile('worker.ts', 'const x = 1', async (path) => {
      const orca = await mount()
      await orca.hooks.fire('editor.save.before', { workspaceId: null, path, text: 'const x = 1' })
      const state = await orca.request('readAloud.state')
      assert.equal(state.file, null)
      assert.equal(state.total, 0)
      await orca.deactivate()
    })
  })

  test('saving another tab mid-read does not steal the voice', async () => {
    await withFile('a.md', 'First file, one paragraph.', async (first) => {
      await withFile('b.md', 'Second file, also one paragraph.', async (second) => {
        const orca = await mount()
        await orca.hooks.fire('editor.save.before', { workspaceId: null, path: first, text: 'x' })
        await orca.request('readAloud.control', { action: 'play' })
        await orca.hooks.fire('editor.save.before', { workspaceId: null, path: second, text: 'x' })
        const state = await orca.request('readAloud.state')
        assert.equal(state.file, first)
        await orca.request('readAloud.control', { action: 'stop' })
        await orca.deactivate()
      })
    })
  })

  test('the shortcut reads the file saved in Orca, not a document left in a Listen view', async () => {
    await withFile('notes.md', 'Saved file, one paragraph.', async (path) => {
      const orca = await mount()
      // A Listen view for some other file is open and has handed its words over.
      await orca.request('readAloud.doc', { text: 'The tutorial of the read aloud. '.repeat(4) })
      await orca.hooks.fire('editor.save.before', { workspaceId: null, path, text: 'Saved file, one paragraph.' })
      // Saving while a view is open does not yank the target; the shortcut does.
      assert.equal((await orca.request('readAloud.state')).file, null)
      await orca.command('readAloud.toggle')
      const state = await orca.request('readAloud.state')
      assert.equal(state.file, path)
      assert.match(state.speaking, /Saved file/)
      await orca.request('readAloud.control', { action: 'stop' })
      await orca.deactivate()
    })
  })

  test('a view playing when the shortcut is pressed keeps control', async () => {
    await withFile('notes.md', 'Saved file, one paragraph.', async (path) => {
      const orca = await mount()
      await orca.hooks.fire('editor.save.before', { workspaceId: null, path, text: 'Saved file, one paragraph.' })
      await orca.request('readAloud.doc', { text: 'Words in the listen view.' })
      await orca.request('readAloud.control', { action: 'play' })
      await orca.command('readAloud.toggle') // pause whatever is talking, do not switch files
      const state = await orca.request('readAloud.state')
      assert.equal(state.file, null)
      assert.equal(state.status, 'paused')
      await orca.request('readAloud.control', { action: 'stop' })
      await orca.deactivate()
    })
  })

  test('holding the shortcut does not flip the reader back on', async () => {
    const orca = await mount()
    await orca.request('readAloud.doc', { text: 'Some words to read out loud.' })
    await orca.command('readAloud.toggle')
    // A held key repeats: the second press arrives while the first is still settling.
    await orca.command('readAloud.toggle')
    await orca.command('readAloud.toggle')
    const state = await orca.request('readAloud.state')
    assert.ok(
      state.status === 'loading' || state.status === 'playing',
      `repeats of one press must not undo it, got ${state.status}`,
    )
    await orca.request('readAloud.control', { action: 'stop' })
    await orca.deactivate()
  })

  test('Play after a dictation pause carries on instead of staying silent', async () => {
    const orca = await mount()
    await orca.request('readAloud.doc', { text: 'A sentence to read. ' + 'More words here. '.repeat(20) })
    await orca.request('readAloud.control', { action: 'play' })
    // Superwhisper pauses every MPRIS player it can see, then sends Play when it is done.
    await orca.request('readAloud.control', { action: 'pause' })
    assert.equal((await orca.request('readAloud.state')).status, 'paused')
    const resumed = await orca.request('readAloud.control', { action: 'play' })
    assert.notEqual(resumed.status, 'paused', 'Play must resume, not leave the reader paused')
    await orca.request('readAloud.control', { action: 'stop' })
    await orca.deactivate()
  })

  test('the headings are listed as places to jump to', async () => {
    const orca = await mount()
    const state = await orca.request('readAloud.doc', {
      text: '# One\n\nFirst.\n\n# Two\n\nSecond.\n\n## Three\n\nThird.',
    })
    assert.deepEqual(
      state.sections.map((section) => section.title),
      ['One', 'Two', 'Three'],
    )
    assert.equal(state.sections[0].index, 0)
    assert.ok(state.sections[1].index > 0)
    await orca.deactivate()
  })

  test('a document with no headings still offers a place in', async () => {
    const orca = await mount()
    const state = await orca.request('readAloud.doc', { text: 'Just one paragraph.' })
    assert.deepEqual(state.sections, [{ title: 'Start', index: 0 }])
    await orca.deactivate()
  })

  test('seeking moves the head from idle, so a long file can be entered in the middle', async () => {
    const orca = await mount()
    // Long enough that each paragraph is its own chunk: short ones pack together.
    const text = Array.from({ length: 12 }, (_, i) => `Paragraph number ${i}. ${'Words here. '.repeat(40)}`).join('\n\n')
    const state = await orca.request('readAloud.doc', { text })
    assert.ok(state.total >= 12)
    const moved = await orca.request('readAloud.seek', { index: 5 })
    assert.equal(moved.index, 5)
    assert.equal(moved.status, 'idle', 'choosing a place is not the same as pressing play')
    const clamped = await orca.request('readAloud.seek', { index: 9999 })
    assert.equal(clamped.index, moved.total - 1)
    await orca.deactivate()
  })

  test('the paragraph arrows step one chunk at a time and stop at the ends', async () => {
    const orca = await mount()
    await orca.request('readAloud.doc', { text: article })
    const forward = await orca.request('readAloud.control', { action: 'next-chunk' })
    assert.equal(forward.index, 1)
    const back = await orca.request('readAloud.control', { action: 'prev-chunk' })
    assert.equal(back.index, 0)
    const before = await orca.request('readAloud.control', { action: 'prev-chunk' })
    assert.equal(before.index, 0)
    await orca.deactivate()
  })

  test('speed is remembered for the session and clamped to what a voice can do', async () => {
    const orca = await mount()
    await orca.request('readAloud.doc', { text: article })
    assert.equal((await orca.request('readAloud.speed', { speed: 1.5 })).speed, 1.5)
    assert.equal((await orca.request('readAloud.speed', { speed: 6 })).speed, 2)
    assert.equal((await orca.request('readAloud.speed', { speed: 0.1 })).speed, 0.5)
    assert.equal((await orca.request('readAloud.state')).speed, 0.5)
    await orca.deactivate()
  })

  test('the setting is where the rate starts from', async () => {
    const orca = await mount({ speed: 1.25 })
    const state = await orca.request('readAloud.doc', { text: article })
    assert.equal(state.speed, 1.25)
    await orca.deactivate()
  })

  test('unloading forgets everything a closed tab left behind', async () => {
    await withFile('notes.md', 'Saved words that should not survive.', async (path) => {
      const orca = await mount()
      await orca.hooks.fire('editor.save.before', { workspaceId: null, path, text: 'Saved words that should not survive.' })
      await orca.request('readAloud.doc', { text: 'Words in a Listen view.' })
      assert.ok((await orca.request('readAloud.state')).total > 0)
      const empty = await orca.request('readAloud.unload')
      assert.equal(empty.total, 0)
      assert.equal(empty.status, 'idle')
      assert.equal(empty.file, null)
      assert.equal(empty.speaking, '')
      // Play has nothing to start, not even the file a save named earlier.
      const played = await orca.request('readAloud.control', { action: 'play' })
      assert.equal(played.total, 0)
      assert.equal(played.status, 'idle')
      assert.match(played.error ?? '', /nothing to read/i)
      await orca.deactivate()
    })
  })

  test('the setting turns the save hook off', async () => {
    await withFile('notes.md', 'Some words.', async (path) => {
      const orca = await mount({ followSaveHook: false })
      await orca.hooks.fire('editor.save.before', { workspaceId: null, path, text: 'Some words.' })
      assert.equal((await orca.request('readAloud.state')).file, null)
      await orca.deactivate()
    })
  })

  test('the status bar says how far it is', async () => {
    const orca = await mount()
    await orca.request('readAloud.doc', { text: article })
    const updates = orca.host.callsOf('statusBar.update') as { text?: string; icon?: string }[]
    assert.equal(updates.at(-1)?.text, `1/${chunks(article, 420).length}`)
    assert.equal(updates.at(-1)?.icon, 'play')
    await orca.deactivate()
  })
})
