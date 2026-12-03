// The Listen view <-> worker contract. Both sides read it; Orca type-checks the names.

export type PlayerStatus = 'idle' | 'loading' | 'playing' | 'paused'

/** Where the voice language came from, so the view can say why it speaks Spanish or English. */
export type LangSource = 'frontmatter' | 'detected' | 'default'

/** A heading the reader can jump to, and the chunk it starts at. */
export type Section = { title: string; index: number }

export type PlayerState = {
  status: PlayerStatus
  /** 0-based index of the chunk being read. */
  index: number
  total: number
  /** The whole chunk being read, word for word: the view must show what is spoken. */
  speaking: string
  lang: string
  langSource: LangSource
  /** The file behind the words, when a save in Orca's own editor named one. */
  file: string | null
  /** Playback rate, applied by mpv. 1 is normal speed. */
  speed: number
  /** Every heading in the document, in order, so a 400-chunk file can be entered halfway. */
  sections: Section[]
  error: string | null
}

export type ControlAction =
  | 'toggle'
  | 'play'
  | 'pause'
  | 'stop'
  | 'restart'
  | 'next-section'
  | 'prev-section'
  | 'next-chunk'
  | 'prev-chunk'

declare module 'orca' {
  interface PluginRequests {
    /** The document the Listen view is showing. The newest one wins. */
    'readAloud.doc': { input: { text: string; lang?: string }; output: PlayerState }
    /** The same document, in pieces: Orca refuses any single plugin message over 65 KB. */
    'readAloud.docPart': {
      input: { id: string; part: number; of: number; text: string; lang?: string }
      output: PlayerState
    }
    'readAloud.control': { input: { action: ControlAction }; output: PlayerState }
    /** Move the reading head without speaking differently: a scrubber, or a heading picker. */
    'readAloud.seek': { input: { index: number }; output: PlayerState }
    /** Playback rate. mpv applies it to the audio it already has, so it is instant and free. */
    'readAloud.speed': { input: { speed: number }; output: PlayerState }
    /** Forget the document: the status bar goes back to "Read" and play has nothing to start. */
    'readAloud.unload': { output: PlayerState }
    'readAloud.state': { output: PlayerState }
  }

  interface PluginPanelEvents {
    'readAloud.state': PlayerState
  }
}
