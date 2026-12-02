// The Listen view <-> worker contract. Both sides read it; Orca type-checks the names.

export type PlayerStatus = 'idle' | 'loading' | 'playing' | 'paused'

export type PlayerState = {
  status: PlayerStatus
  /** 0-based index of the paragraph being read. */
  index: number
  total: number
  /** First words of the paragraph being read, for the view. */
  excerpt: string
  lang: string
  error: string | null
}

declare module 'orca' {
  interface PluginRequests {
    /** The document the Listen view is showing. The newest one wins. */
    'readAloud.doc': { input: { text: string; lang?: string }; output: PlayerState }
    'readAloud.control': {
      input: { action: 'toggle' | 'play' | 'pause' | 'stop' | 'restart' }
      output: PlayerState
    }
    'readAloud.state': { output: PlayerState }
  }
  interface PluginPanelEvents {
    'readAloud.state': PlayerState
  }
}
