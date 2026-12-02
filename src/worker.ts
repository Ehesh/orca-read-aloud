/** The reader lives here, not in the view: switching the Listen view off (or to Source) must not
 *  stop the audio, and the status-bar button must work with no view open at all. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { commandFor, ENGINES, synthesize, type EngineName } from './engine'
import { MpvPlayer } from './player'
import { chunks, frontmatterLang } from './text'
import type { PlayerState } from './protocol'

type Settings = {
  engine: EngineName
  kokoroCommand: string
  engineCommand: string
  voiceEnglish: string
  voiceSpanish: string
  defaultLang: string
  speed: number
  skipCode: boolean
}

const IDLE: PlayerState = { status: 'idle', index: 0, total: 0, excerpt: '', lang: 'en', error: null }

const excerpt = (text: string): string => (text.length > 240 ? `${text.slice(0, 237)}…` : text)

/** Kokoro's own codes; anything else is passed through so custom engines see the real tag. */
const kokoroLang = (lang: string): string => {
  const tag = lang.toLowerCase()
  if (tag.startsWith('es')) {
    return 'es'
  }
  return tag.startsWith('en') ? 'en-us' : tag
}

async function readSettings(orca: OrcaWorkerApi): Promise<Settings> {
  const raw = await orca.settings.get()
  const text = (key: string, fallback: string): string => {
    const value = raw[key]
    return typeof value === 'string' && value.trim() ? value.trim() : fallback
  }
  const number = (key: string, fallback: number): number => {
    const value = raw[key]
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
  }
  const engine = text('engine', 'kokoro')
  return {
    engine: (ENGINES as readonly string[]).includes(engine) ? (engine as EngineName) : 'kokoro',
    kokoroCommand: text('kokoroCommand', '~/.local/bin/read-aloud-kokoro'),
    engineCommand: text('engineCommand', ''),
    voiceEnglish: text('voiceEnglish', 'af_heart'),
    voiceSpanish: text('voiceSpanish', 'em_alex'),
    defaultLang: text('defaultLang', 'en'),
    speed: Math.min(2, Math.max(0.5, number('speed', 1))),
    skipCode: raw.skipCode !== false,
  }
}

class Reader {
  private settings: Settings | null = null
  private state: PlayerState = { ...IDLE }
  private text = ''
  private parts: string[] = []
  private lang = 'en'
  private generation = 0
  private paused = false
  private wake: (() => void) | null = null
  private cache = new Map<number, Promise<string | null>>()
  private dir: string | null = null
  private abort: AbortController | null = null
  private readonly player = new MpvPlayer()

  constructor(
    private readonly orca: OrcaWorkerApi,
    private readonly publish: (state: PlayerState) => void,
  ) {}

  async refreshSettings(): Promise<void> {
    this.settings = await readSettings(this.orca)
    if (this.text) {
      // A voice or engine change applies from the next chunk; the place is kept.
      this.parts = chunks(this.text, 420, { skipCode: this.settings.skipCode })
      this.cache.clear()
      this.state = { ...this.state, total: this.parts.length }
      this.publish(this.state)
    }
  }

  get current(): PlayerState {
    return this.state
  }

  /** The newest document wins. Typing while it reads does not restart it: the text is replaced
   *  in place and reading carries on from the paragraph it is on. */
  load(text: string, lang?: string): PlayerState {
    this.text = text
    const settings = this.settings
    this.parts = settings ? chunks(text, 420, { skipCode: settings.skipCode }) : []
    this.lang = lang || frontmatterLang(text) || settings?.defaultLang || 'en'
    this.cache.clear()
    const last = Math.max(0, this.parts.length - 1)
    this.state = {
      ...this.state,
      total: this.parts.length,
      lang: this.lang,
      index: this.state.status === 'idle' ? 0 : Math.min(this.state.index, last),
    }
    this.publish(this.state)
    return this.state
  }

  async control(action: 'toggle' | 'play' | 'pause' | 'stop' | 'restart'): Promise<PlayerState> {
    switch (action) {
      case 'play':
        await this.play()
        break
      case 'pause':
        await this.pause()
        break
      case 'stop':
        await this.stop()
        break
      case 'restart':
        await this.stop()
        await this.play()
        break
      case 'toggle':
        if (this.state.status === 'playing' || this.state.status === 'loading') {
          await this.pause()
        } else if (this.state.status === 'paused') {
          await this.resume()
        } else {
          await this.play()
        }
        break
    }
    return this.state
  }

  private async play(): Promise<void> {
    if (!this.parts.length) {
      await this.fail(new Error('There is nothing to read. Open a markdown file in the Listen view first.'))
      return
    }
    await this.player.stop()
    this.generation += 1
    const generation = this.generation
    this.paused = false
    this.cache.clear()
    this.abort = new AbortController()
    this.state = { ...this.state, status: 'loading', index: 0, error: null, total: this.parts.length }
    this.publish(this.state)
    void this.run(generation)
  }

  private async run(generation: number): Promise<void> {
    while (generation === this.generation && this.state.index < this.parts.length) {
      const index = this.state.index
      await this.waitWhilePaused()
      if (generation !== this.generation) {
        return
      }
      this.state = { ...this.state, status: 'loading', index, excerpt: excerpt(this.parts[index]) }
      this.publish(this.state)
      const audio = await this.audio(index, generation)
      if (generation !== this.generation || !audio) {
        return
      }
      // The next paragraph synthesises while this one speaks: the gap between them disappears.
      void this.audio(index + 1, generation)
      await this.waitWhilePaused()
      if (generation !== this.generation) {
        return
      }
      this.state = { ...this.state, status: 'playing' }
      this.publish(this.state)
      await this.player.start(audio)
      await this.player.whenDone()
      if (generation !== this.generation) {
        return
      }
      this.state = { ...this.state, index: index + 1 }
    }
    if (generation === this.generation) {
      this.state = { ...IDLE, total: this.parts.length, lang: this.lang }
      this.publish(this.state)
      await this.cleanup()
    }
  }

  private audio(index: number, generation: number): Promise<string | null> {
    if (index >= this.parts.length || generation !== this.generation) {
      return Promise.resolve(null)
    }
    const cached = this.cache.get(index)
    if (cached) {
      return cached
    }
    const promise = this.synthesize(index, generation)
    this.cache.set(index, promise)
    return promise
  }

  private async synthesize(index: number, generation: number): Promise<string | null> {
    const settings = this.settings
    if (!settings) {
      return null
    }
    try {
      const dir = await this.workDir()
      const input = join(dir, `part-${index}.txt`)
      const output = join(dir, `part-${index}.wav`)
      const command = commandFor(
        {
          engine: settings.engine,
          kokoroCommand: settings.kokoroCommand,
          engineCommand: settings.engineCommand,
          speed: settings.speed,
          voice: this.lang.toLowerCase().startsWith('es') ? settings.voiceSpanish : settings.voiceEnglish,
          lang: kokoroLang(this.lang),
        },
        input,
        output,
      )
      await synthesize(command, this.parts[index], input, this.abort?.signal)
      return output
    } catch (error) {
      if (generation === this.generation) {
        await this.fail(error)
      }
      return null
    }
  }

  private async pause(): Promise<void> {
    if (this.state.status === 'idle') {
      return
    }
    this.paused = true
    this.state = { ...this.state, status: 'paused' }
    this.publish(this.state)
    await this.player.setPaused(true)
  }

  private async resume(): Promise<void> {
    if (!this.paused) {
      return
    }
    this.paused = false
    this.state = { ...this.state, status: this.player.playing ? 'playing' : 'loading' }
    this.publish(this.state)
    await this.player.setPaused(false)
    const wake = this.wake
    this.wake = null
    wake?.()
  }

  private async stop(): Promise<void> {
    this.generation += 1
    this.paused = false
    const wake = this.wake
    this.wake = null
    wake?.()
    this.abort?.abort()
    await this.player.stop()
    this.state = { ...IDLE, total: this.parts.length, lang: this.lang }
    this.publish(this.state)
    await this.cleanup()
  }

  private waitWhilePaused(): Promise<void> {
    if (!this.paused) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      this.wake = resolve
    })
  }

  private async workDir(): Promise<string> {
    if (!this.dir) {
      this.dir = await mkdtemp(join(tmpdir(), 'read-aloud-'))
    }
    return this.dir
  }

  private async cleanup(): Promise<void> {
    const dir = this.dir
    this.dir = null
    this.cache.clear()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }

  private async fail(error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error)
    this.generation += 1
    this.paused = false
    await this.player.stop()
    this.state = { ...IDLE, total: this.parts.length, lang: this.lang, error: message }
    this.publish(this.state)
    await this.cleanup()
    await this.orca.host
      .call('notifications.show', { title: 'Read Aloud could not speak', body: message.slice(0, 400) })
      .catch(() => undefined)
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  let reader: Reader | null = null
  let starting: Promise<Reader> | null = null

  const publish = (state: PlayerState): void => {
    orca.panels.post('readAloud.state', state)
    const busy = state.status === 'playing' || state.status === 'loading'
    void orca.host
      .call('statusBar.update', {
        id: 'transport',
        icon: state.status === 'paused' || !busy ? 'play' : 'pause',
        text: state.total ? `${Math.min(state.index + 1, state.total)}/${state.total}` : 'Read',
        tone: busy ? 'accent' : 'neutral',
        tooltip:
          state.status === 'playing' || state.status === 'loading'
            ? 'Read Aloud — click to pause'
            : state.status === 'paused'
              ? 'Read Aloud — click to resume'
              : 'Read Aloud — play the file open in the Listen view',
      })
      .catch(() => undefined)
  }

  const ready = (): Promise<Reader> => {
    if (reader) {
      return Promise.resolve(reader)
    }
    // One start at a time: a view that opens and asks at once must not get a reader whose
    // settings are still loading.
    starting ??= (async () => {
      const created = new Reader(orca, publish)
      await created.refreshSettings()
      reader = created
      return created
    })()
    return starting
  }

  // The worker may start before a view exists (a status bar item keeps it alive), so the
  // settings are read on demand and refreshed when the user edits them.
  void ready().then(() => orca.settings.onDidChange(() => void ready().then((it) => it.refreshSettings())))

  orca.panels.handle('readAloud.doc', async ({ text, lang }) => (await ready()).load(text, lang))
  orca.panels.handle('readAloud.control', async ({ action }) => (await ready()).control(action))
  orca.panels.handle('readAloud.state', async () => (await ready()).current)

  orca.commands.register('readAloud.toggle', async () => {
    await (await ready()).control('toggle')
  })
  orca.commands.register('readAloud.stop', async () => {
    await (await ready()).control('stop')
  })
  orca.commands.register('readAloud.restart', async () => {
    await (await ready()).control('restart')
  })
}
