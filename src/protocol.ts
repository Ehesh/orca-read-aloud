// The Listen view <-> worker contract. Both sides read it; Orca type-checks the names.

export type PlayerStatus = 'idle' | 'loading' | 'playing' | 'paused'

/** Where the voice language came from, so the view can say why it speaks Spanish or English. */
export type LangSource = 'frontmatter' | 'detected' | 'default'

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
    'readAloud.state': { output: PlayerState }
  }
  interface PluginPanelEvents {
    'readAloud.state': PlayerState
  }
}
