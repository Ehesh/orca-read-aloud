/** The reader lives here, not in the view: switching the Listen view off (or to Source) must not
 *  stop the audio, and the status-bar button must work with no view open at all. */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { commandFor, ENGINES, synthesize, type EngineName } from './engine'
import { MediaSession } from './mpris'
import { MpvPlayer } from './player'
import { chunkParts, detectLang, frontmatterLang, type Chunk } from './text'
import type { ControlAction, LangSource, PlayerState, Section } from './protocol'

type Settings = {
  engine: EngineName
  kokoroCommand: string
  engineCommand: string
  voiceEnglish: string
  voiceSpanish: string
  defaultLang: string
  autoDetect: boolean
  speed: number
  skipCode: boolean
  followSaveHook: boolean
}

const IDLE: PlayerState = {
  status: 'idle',
  index: 0,
  total: 0,
  speaking: '',
  lang: 'en',
  langSource: 'default',
  file: null,
  speed: 1,
  sections: [],
  error: null,
}

/** One per worker. Tests and headless runs say no, so a test never fights the real plugin for the
 *  bus name dictation apps look for. */
const media = new MediaSession(process.env.READ_ALOUD_NO_MEDIA_SESSION !== '1')

/** Files Orca's own editor can save that are worth reading out loud. A save of anything else
 *  (a .ts, a .json) never becomes the thing being read. */const READABLE = /\.(md|markdown|mdx|qmd|rmd|txt)$/i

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
    autoDetect: raw.autoDetect !== false,
    speed: Math.min(2, Math.max(0.5, number('speed', 1))),
    skipCode: raw.skipCode !== false,
    followSaveHook: raw.followSaveHook !== false,
  }
}

class Reader {
  private settings: Settings | null = null
  private state: PlayerState = { ...IDLE }
  private text = ''
  /** Where the words come from: the Listen view pushes a document, or a save in Orca's own editor
   *  names a file that is read off disk whenever reading starts. */
  private target: { kind: 'doc'; text: string } | { kind: 'file'; path: string; text: string } = {
    kind: 'doc',
    text: '',
  }
  private file: string | null = null
  /** The last file Orca's own editor saved, kept even while a Listen view owns the target, so the
   *  keyboard can always mean "the file I am writing in". */
  private saved: { path: string; text: string } | null = null
  private hasDoc = false
  /** A document arriving in pieces, because a single plugin message may not exceed 65 KB. */
  private upload: { id: string; of: number; got: string[] } | null = null
  private parts: Chunk[] = []
  private lang = 'en'
  private langSource: LangSource = 'default'
  private generation = 0
  private paused = false
  /** Playback rate. The setting is the starting point; the view's control changes it for the
   *  session, because a person who slowed it down to check a word wants it slow tomorrow too. */
  private speed = 1
  private speedChosen = false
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
    if (!this.speedChosen && this.settings.speed !== this.speed) {
      this.speed = this.settings.speed
      await this.player.setRate(this.speed)
    }
    if (this.text) {
      // A voice or engine change applies from the next chunk; the place is kept.
      this.parts = chunkParts(this.text, 420, { skipCode: this.settings.skipCode })
      this.cache.clear()
      this.state = { ...this.state, total: this.parts.length, sections: this.sectionsOf() }
      this.publish(this.state)
    }
  }

  get current(): PlayerState {
    return this.state
  }

  /** Rate for this session. Cheap: mpv stretches the audio it already has, so a paragraph is not
   *  thrown away just because it is wanted a little faster. */
  async setSpeed(speed: number): Promise<PlayerState> {
    const rate = Math.min(2, Math.max(0.5, speed))
    this.speed = rate
    this.speedChosen = true
    this.state = { ...this.state, speed: rate }
    this.publish(this.state)
    await this.player.setRate(rate)
    return this.state
  }

  /** Let go of the document: no file, no text, nothing for the status bar to count and nothing
   *  for play to start. Stop keeps the place, which is the point of stop; this is how the words
   *  leave memory when the tab that was reading them is closed. */
  async unload(): Promise<PlayerState> {
    await this.stop()
    this.generation += 1
    this.abort?.abort()
    this.target = { kind: 'doc', text: '' }
    this.text = ''
    this.parts = []
    this.saved = null
    this.hasDoc = false
    this.file = null
    this.upload = null
    this.paused = false
    this.cache.clear()
    this.state = { ...IDLE, speed: this.speed }
    this.publish(this.state)
    await this.cleanup()
    return this.state
  }

  /** Put the reading head somewhere: the heading picker, a scrubber, or the arrows. Works from
   *  idle too, so the place can be chosen before the first word. */
  async jumpTo(index: number): Promise<PlayerState> {
    await this.seek(index)
    return this.state
  }

  /** The newest document wins. Typing while it reads does not restart it: the text is replaced
   *  in place and reading carries on from the paragraph it is on. */
  load(text: string, lang?: string): PlayerState {
    this.target = { kind: 'doc', text }
    this.file = null
    this.hasDoc = true
    return this.apply(text, lang)
  }

  /** A document in pieces. Orca refuses any single plugin message over 65 KB, and a chapter is
   *  bigger than that; the pieces are joined here and only then read. */
  part(id: string, index: number, of: number, text: string, lang?: string): PlayerState {
    if (!this.upload || this.upload.id !== id) {
      this.upload = { id, of, got: [] }
    }
    this.upload.got[index] = text
    if (this.upload.got.filter((piece) => typeof piece === 'string').length < of) {
      return this.state
    }
    const whole = this.upload.got.join('')
    this.upload = null
    return this.load(whole, lang)
  }

  /** The save hook's path: Orca's own editor keeps its text to itself, but a save hands us the
   *  file's path and contents, and the path is enough to read it from disk later. Nothing is
   *  switched while something else is being read, so saving another tab never steals the voice. */
  follow(path: string, text: string): PlayerState | null {
    if (!READABLE.test(path)) {
      return null
    }
    const changed = this.saved?.path !== path
    this.saved = { path, text }
    if (changed) {
      // Which file the shortcut reads is otherwise only a tooltip; say it once, out loud.
      void this.orca.host
        .call('notifications.show', {
          title: 'Read Aloud',
          body: this.hasDoc
            ? `Play and the shortcut now read ${basename(path)}`
            : `Now reading ${basename(path)}`,
        })
        .catch(() => undefined)
    }
    // A Listen view that is open owns the target, so saving another file never pulls the words out
    // from under it. With no view open, a save names what to read.
    if (this.hasDoc) {
      return null
    }
    const speaking = this.state.status === 'playing' || this.state.status === 'loading'
    if (speaking && this.file !== path) {
      return null
    }
    this.target = { kind: 'file', path, text }
    this.file = path
    return this.apply(text)
  }

  get followsSaveHook(): boolean {
    return this.settings?.followSaveHook !== false
  }

  /** The one place the text is split, whatever named it. */
  private apply(text: string, lang?: string): PlayerState {
    this.text = text
    const settings = this.settings
    this.parts = settings ? chunkParts(text, 420, { skipCode: settings.skipCode }) : []
    const decided = this.decideLang(text, lang)
    this.lang = decided.lang
    this.langSource = decided.source
    this.cache.clear()
    const last = Math.max(0, this.parts.length - 1)
    this.state = {
      ...this.state,
      total: this.parts.length,
      lang: this.lang,
      langSource: this.langSource,
      file: this.file,
      speed: this.speed,
      sections: this.sectionsOf(),
      // A document arriving is a fresh start: the last "nothing to read" is no longer true.
      error: null,
      index: this.state.status === 'idle' ? 0 : Math.min(this.state.index, last),
    }
    this.publish(this.state)
    return this.state
  }

  /** Every heading and the chunk it starts at: a 400-chunk chapter needs a way in at the middle
   *  that is not "press next four hundred times". A document with no headings still offers its
   *  first chunk, so the picker is never empty. */
  private sectionsOf(): Section[] {
    const out: Section[] = []
    let seen = -1
    for (let index = 0; index < this.parts.length; index++) {
      const part = this.parts[index]
      if (part.section === seen) {
        continue
      }
      seen = part.section
      out.push({ title: part.title || (part.section === 0 ? 'Start' : `Section ${part.section + 1}`), index })
    }
    return out
  }

  /** Frontmatter wins because the author said it out loud; then the words themselves; then the
   *  setting. A Spanish file with no frontmatter must not be read by an English voice. */
  private decideLang(text: string, explicit?: string): { lang: string; source: LangSource } {
    if (explicit) {
      return { lang: explicit, source: 'frontmatter' }
    }
    const declared = frontmatterLang(text)
    if (declared) {
      return { lang: declared, source: 'frontmatter' }
    }
    if (this.settings?.autoDetect !== false) {
      const detected = detectLang(text)
      if (detected) {
        return { lang: detected, source: 'detected' }
      }
    }
    return { lang: this.settings?.defaultLang || 'en', source: 'default' }
  }

  /** The shortcut means "the file I am writing in": with a view open, the words it holds may be
   *  some other tab entirely, so starting from idle goes back to the last file saved in Orca. */
  private async takeSavedFile(): Promise<void> {
    if (!this.saved) {
      return
    }
    this.target = { kind: 'file', path: this.saved.path, text: this.saved.text }
    this.file = this.saved.path
    this.apply(this.saved.text)
    await this.readTargetFromDisk()
  }

  /** Holding a shortcut sends it more than once, and each repeat would flip the reader back:
   *  a person pressing play-or-pause in a hurry gets silence and cannot tell why. */
  private static readonly TOGGLE_SETTLE_MS = 350
  private lastToggle = 0

  async control(action: ControlAction, source: 'view' | 'key' = 'view'): Promise<PlayerState> {
    if (source === 'key' && action === 'toggle') {
      const now = Date.now()
      if (now - this.lastToggle < Reader.TOGGLE_SETTLE_MS) {
        return this.state
      }
      this.lastToggle = now
    }
    if (source === 'key' && this.state.status === 'idle' && (action === 'play' || action === 'toggle')) {
      await this.takeSavedFile()
    }
    switch (action) {
      case 'play':
        // A dictation app that paused us sends Play, not Toggle: carry on from the same sentence.
        // Repeated Play while it is already speaking is how a media bridge retries, and restarting
        // the paragraph for each one is what makes the fans spin.
        if (this.state.status === 'playing' || this.state.status === 'loading') {
          break
        }
        await (this.state.status === 'paused' ? this.resume() : this.play())
        break
      case 'pause':
        await this.pause()
        break
      case 'stop':
        await this.stop()
        break
      case 'restart':
        await this.stop()
        await this.seek(0)
        await this.play()
        break
      case 'next-section':
      case 'prev-section': {
        // Where the sections are depends on the current text, which may have changed on disk.
        await this.readTargetFromDisk()
        const target = this.sectionTarget(action === 'next-section' ? 1 : -1)
        if (target !== null) {
          await this.seek(target)
        }
        break
      }
      case 'next-chunk':
        await this.seek(this.state.index + 1)
        break
      case 'prev-chunk':
        await this.seek(this.state.index - 1)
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

  /** The first chunk of the next section, or of the previous one; null when there is none. */
  private sectionTarget(direction: 1 | -1): number | null {
    const from = this.state.index
    const current = this.parts[from]?.section ?? 0
    if (direction === 1) {
      const hit = this.parts.findIndex((part, index) => index > from && part.section > current)
      return hit === -1 ? null : hit
    }
    for (let index = from - 1; index >= 0; index -= 1) {
      if (this.parts[index].section < current) {
        const section = this.parts[index].section
        let start = index
        while (start > 0 && this.parts[start - 1].section === section) {
          start -= 1
        }
        return start
      }
    }
    return from > 0 ? 0 : null
  }

  private async play(): Promise<void> {
    await this.readTargetFromDisk()
    if (!this.parts.length) {
      await this.fail(
        new Error(
          'There is nothing to read yet. Save the file once (Ctrl+S) so Read Aloud knows which one you mean, or open it in the Listen view.',
        ),
      )
      return
    }
    await this.player.stop()
    this.generation += 1
    const generation = this.generation
    this.paused = false
    this.cache.clear()
    this.abort = new AbortController()
    const index = Math.min(this.state.index, this.parts.length - 1)
    this.state = {
      ...this.state,
      status: 'loading',
      index,
      speaking: this.parts[index].text,
      error: null,
      total: this.parts.length,
    }
    this.publish(this.state)
    void this.run(generation)
  }

  /** The file may have been edited and saved since it was last named, by Orca's own editor or by
   *  anything else; read it again before speaking, so the voice matches the tab. A file that has
   *  gone away keeps the text we last had. */
  private async readTargetFromDisk(): Promise<void> {
    if (this.target.kind !== 'file') {
      return
    }
    try {
      const text = await readFile(this.target.path, 'utf8')
        if (text !== this.text) {
        this.apply(text)
      }
    } catch {
      // Deleted or unreadable: speak what we have rather than nothing.
    }
  }

  /** Move the reading head. While speaking this restarts the loop from `index`, which is how a
   *  section jump skips the rest of a section instead of waiting for it. */
  private async seek(index: number): Promise<void> {
    await this.readTargetFromDisk()
    if (!this.parts.length) {
      return
    }
    const at = Math.min(Math.max(0, index), this.parts.length - 1)
    const idle = this.state.status === 'idle'
    this.abort?.abort()
    await this.player.stop()
    this.generation += 1
    this.cache.clear()
    this.state = {
      ...this.state,
      index: at,
      speaking: this.parts[at].text,
      error: null,
      status: idle ? 'idle' : this.paused ? 'paused' : 'loading',
    }
    this.publish(this.state)
    if (idle) {
      return
    }
    this.abort = new AbortController()
    void this.run(this.generation)
  }

  private async run(generation: number): Promise<void> {
    try {
      await this.loop(generation)
    } catch (error) {
      // A dead audio device or a missing mpv must show up as an error, not as an unhandled
      // rejection in the worker's log.
      if (generation === this.generation) {
        await this.fail(error)
      }
    }
  }

  private async loop(generation: number): Promise<void> {
    while (generation === this.generation && this.state.index < this.parts.length) {
      const index = this.state.index
      await this.waitWhilePaused()
      if (generation !== this.generation) {
        return
      }
      this.state = { ...this.state, status: 'loading', index, speaking: this.parts[index].text }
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
      await this.player.start(audio, this.paused)
      if (this.paused && generation === this.generation) {
        // Paused while this paragraph was being written to disk: say so, instead of claiming to
        // play a file that is sitting there silent.
        this.state = { ...this.state, status: 'paused' }
        this.publish(this.state)
      }
      await this.player.whenDone()
      if (generation !== this.generation) {
        return
      }
      this.state = { ...this.state, index: index + 1 }
    }
    if (generation === this.generation) {
      this.state = { ...IDLE, total: this.parts.length, lang: this.lang, langSource: this.langSource, file: this.file }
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
          // Always at normal speed: the rate is mpv's, applied to the audio it already has. Asking
          // the engine for 1.5x and mpv for 1.5x as well would play it at 2.25x.
          speed: 1,
          voice: this.lang.toLowerCase().startsWith('es') ? settings.voiceSpanish : settings.voiceEnglish,
          lang: kokoroLang(this.lang),
        },
        input,
        output,
      )
      await synthesize(command, this.parts[index].text, input, this.abort?.signal)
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
    if (this.player.playing) {
      this.state = { ...this.state, status: 'playing' }
      this.publish(this.state)
      await this.player.setPaused(false)
      return
    }
    // The audio that was paused is gone: mpv exited, or was killed by a reload or the audio
    // device. Saying "resuming" into silence is the worst outcome, so speak this chunk again.
    this.state = { ...this.state, status: 'loading' }
    this.publish(this.state)
    const wake = this.wake
    this.wake = null
    if (wake) {
      wake()
      return
    }
    this.generation += 1
    this.abort = new AbortController()
    void this.run(this.generation)
  }

  private async stop(): Promise<void> {
    this.generation += 1
    this.paused = false
    const wake = this.wake
    this.wake = null
    wake?.()
    this.abort?.abort()
    await this.player.stop()
    this.state = { ...IDLE, total: this.parts.length, lang: this.lang, langSource: this.langSource, file: this.file }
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
    this.state = {
      ...IDLE,
      total: this.parts.length,
      lang: this.lang,
      langSource: this.langSource,
      file: this.file,
      error: message,
    }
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

  // Dictation apps ask the session bus to pause whatever is playing; this answers for us.
  media.onAction((action) => {
    void ready().then((it) => it.control(action))
  })

  const publish = (state: PlayerState): void => {
    orca.panels.post('readAloud.state', state)
    media.setStatus(
      state.status === 'playing' || state.status === 'loading' ? 'Playing' : state.status === 'paused' ? 'Paused' : 'Stopped',
    )
    const busy = state.status === 'playing' || state.status === 'loading'
    void orca.host
      .call('statusBar.update', {
        id: 'transport',
        icon: state.status === 'paused' || !busy ? 'play' : 'pause',
        text: state.total ? `${Math.min(state.index + 1, state.total)}/${state.total}` : 'Read',
        tone: busy ? 'accent' : 'neutral',
        tooltip: state.file
          ? `Read Aloud — ${basename(state.file)}, ${state.status === 'paused' ? 'click to resume' : state.status === 'idle' ? 'click to read' : 'click to pause'}`
          : state.status === 'playing' || state.status === 'loading'
            ? 'Read Aloud — click to pause'
            : state.status === 'paused'
              ? 'Read Aloud — click to resume'
              : 'Read Aloud — read the file you last saved in Orca, or the one in the Listen view',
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
  orca.panels.handle('readAloud.docPart', async ({ id, part, of, text, lang }) =>
    (await ready()).part(id, part, of, text, lang),
  )
  orca.panels.handle('readAloud.control', async ({ action }) => (await ready()).control(action))
  orca.panels.handle('readAloud.seek', async ({ index }) => (await ready()).jumpTo(index))
  orca.panels.handle('readAloud.unload', async () => (await ready()).unload())
  orca.panels.handle('readAloud.speed', async ({ speed }) => (await ready()).setSpeed(speed))
  orca.panels.handle('readAloud.state', async () => (await ready()).current)

  // A plugin cannot read Orca's own editor, but a save hands over the path and the text: that is
  // what lets the keys work while the rich editor is the tab in front, with no Listen view open.
  orca.hooks.on('editor.save.before', (event) => {
    void ready().then((it) => {
      if (it.followsSaveHook) {
        it.follow(event.path, event.text)
      }
    })
  })

  orca.commands.register('readAloud.toggle', async () => {
    await (await ready()).control('toggle', 'key')
  })
  orca.commands.register('readAloud.stop', async () => {
    await (await ready()).control('stop', 'key')
  })
  orca.commands.register('readAloud.unload', async () => {
    await (await ready()).unload()
  })
  orca.commands.register('readAloud.restart', async () => {
    await (await ready()).control('restart', 'key')
  })
  orca.commands.register('readAloud.nextSection', async () => {
    await (await ready()).control('next-section', 'key')
  })
  orca.commands.register('readAloud.prevSection', async () => {
    await (await ready()).control('prev-section', 'key')
  })
  orca.commands.register('readAloud.nextChunk', async () => {
    await (await ready()).control('next-chunk', 'key')
  })
  orca.commands.register('readAloud.prevChunk', async () => {
    await (await ready()).control('prev-chunk', 'key')
  })
}

/** A worker that stops must not leave an MPRIS player claiming to be paused for a dictation app. */
export async function deactivate(): Promise<void> {
  await media.stop()
}
