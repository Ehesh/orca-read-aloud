import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import { chunks } from './text'
import * as worker from './worker'

/** The worker is mounted with a fake engine, so no model and no audio device are needed. */
const mount = (settings: Record<string, string | number | boolean> = {}) =>
  mountWorker(worker, {
    host: mockHost({
      settings: { engine: 'custom', engineCommand: 'true', voiceEnglish: 'af_heart', ...settings },
    }),
  })

const article = ['# A title', 'First paragraph here.', 'A second one, a bit longer than the first.', '```\ncode()\n```', 'The end.'].join('\n\n')

describe('the reader', () => {
  test('counts the same chunks the text splitter makes', async () => {
    const orca = await mount()
    const state = await orca.request('readAloud.doc', { text: article })
    assert.equal(state.status, 'idle')
    assert.equal(state.total, chunks(article, 420).length)
    assert.equal(state.index, 0)
    await orca.deactivate()
  })

  test('reads the language from the frontmatter, and Spanish picks the Spanish voice', async () => {
    const orca = await mount()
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
    assert.equal((await orca.request('readAloud.control', { action: 'next-section' })).index, 1)
    assert.equal((await orca.request('readAloud.control', { action: 'next-section' })).index, 2)
    // There is no fourth section: the head stays where it is.
    assert.equal((await orca.request('readAloud.control', { action: 'next-section' })).index, 2)
    assert.equal((await orca.request('readAloud.control', { action: 'prev-section' })).index, 1)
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

  test('the status bar says how far it is', async () => {
    const orca = await mount()
    await orca.request('readAloud.doc', { text: article })
    const updates = orca.host.callsOf('statusBar.update') as { text?: string; icon?: string }[]
    assert.equal(updates.at(-1)?.text, `1/${chunks(article, 420).length}`)
    assert.equal(updates.at(-1)?.icon, 'play')
    await orca.deactivate()
  })
})
