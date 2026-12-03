/** mpv, driven over its JSON IPC socket, so pause/resume works on audio that is already playing
 *  and the process outlives any frame or panel that asked for it. */

import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Every player this process started. A worker that is reloaded or killed mid-read would leave
 *  its mpv running and audible with nothing left to control it, so die with them. */
const spawned = new Set<ChildProcess>()
const killAll = (): void => {
  for (const child of spawned) {
    child.kill('SIGKILL')
  }
  spawned.clear()
}
process.once('exit', killAll)
process.once('SIGTERM', killAll)
process.once('SIGINT', killAll)

async function waitForSocket(path: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      await send(path, { command: ['get_property', 'idle-active'] })
      return
    } catch {
      await delay(40)
    }
  }
  throw new Error('mpv did not answer on its control socket. Is mpv installed?')
}

function send(socket: string, payload: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = connect(socket)
    client.on('connect', () => {
      client.write(`${JSON.stringify(payload)}\n`)
      client.end()
      resolve()
    })
    client.on('error', reject)
  })
}

export class MpvPlayer {
  private child: ChildProcess | null = null
  private socket: string | null = null
  private exited: Promise<void> = Promise.resolve()
  /** Remembered across files: a pause pressed while the next chunk is still being synthesised
   *  must apply to the file that starts a moment later, not be lost in the gap. */
  private wanted: boolean | null = null
  /** Playback rate, remembered across files for the same reason as the pause. */
  private rate = 1

  get playing(): boolean {
    return this.child !== null
  }

  /** Starts the file and resolves once mpv answers, so a pause right after play lands. */
  /** `paused` carries the reader's state into the new file: a pause pressed while the next
   *  paragraph was still synthesising belongs to this file, not to the one that just ended. It
   *  also clears the flag, so a pause from the previous paragraph can never start this one muted
   *  and leave `whenDone()` waiting forever. */
  async start(wav: string, paused = false): Promise<void> {
    this.wanted = paused
    await this.stop()
    const dir = await mkdtemp(join(tmpdir(), 'read-aloud-'))
    const socket = join(dir, 'mpv.sock')
    const child = spawn(
      'mpv',
      ['--no-video', '--really-quiet', '--no-terminal', '--no-config', '--keep-open=no', `--input-ipc-server=${socket}`, '--', wav],
      { stdio: 'ignore' },
    )
    spawned.add(child)
    this.child = child
    this.socket = socket
    this.exited = new Promise<void>((resolve) => {
      child.once('exit', () => {
        spawned.delete(child)
        if (this.child === child) {
          this.child = null
          this.socket = null
        }
        void rm(dir, { recursive: true, force: true })
        resolve()
      })
      child.once('error', () => resolve())
    })
    await waitForSocket(socket)
    if (this.rate !== 1) {
      await this.setRate(this.rate)
    }
    if (this.wanted) {
      await this.setPaused(true)
    }
  }

  /** Rate without touching the audio: mpv time-stretches the file it already has, so changing
   *  speed mid-sentence is instant and does not throw away a synthesised paragraph. */
  async setRate(rate: number): Promise<void> {
    this.rate = rate
    const socket = this.socket
    if (!socket) {
      return
    }
    try {
      await send(socket, { command: ['set_property', 'speed', rate] })
    } catch {
      // The file ended between the click and the command: the next one starts at the new rate.
    }
  }

  /** Resolves when the file finished (or was stopped) — the worker's cue to speak the next one. */
  whenDone(): Promise<void> {
    return this.exited
  }

  async setPaused(paused: boolean): Promise<void> {
    this.wanted = paused
    const socket = this.socket
    if (!socket) {
      return
    }
    try {
      await send(socket, { command: ['set_property', 'pause', paused] })
    } catch {
      // The file ended between the click and the command: nothing left to pause.
    }
  }

  async stop(): Promise<void> {
    const child = this.child
    if (!child) {
      return
    }
    this.child = null
    this.socket = null
    child.kill('SIGTERM')
    await Promise.race([this.exited, delay(400)])
    child.kill('SIGKILL')
    spawned.delete(child)
  }
}
