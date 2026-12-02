/** The playback status dictation apps look for.
 *
 *  "Pause the music while I talk" is asked over MPRIS, and mpv does not speak it: a browser does,
 *  which is why dictation pauses a YouTube tab and not this. So the worker owns a small MPRIS
 *  player of its own, served by `scripts/mpris-bridge.py`, and reports what it is doing to it. */

import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export type MediaStatus = 'Playing' | 'Paused' | 'Stopped'
export type MediaAction = 'play' | 'pause' | 'stop'

const BRIDGE = fileURLToPath(new URL('../scripts/mpris-bridge.py', import.meta.url))

/** Children are killed with the worker: an MPRIS player with no reader behind it would tell a
 *  dictation app it paused something that no longer exists. */
const running = new Set<ChildProcess>()
const killAll = (): void => {
  for (const child of running) {
    child.kill('SIGTERM')
  }
  running.clear()
}
process.once('exit', killAll)
process.once('SIGTERM', killAll)
process.once('SIGINT', killAll)

export class MediaSession {
  private server: Server | null = null
  private child: ChildProcess | null = null
  private client: Socket | null = null
  private dir: string | null = null
  private status: MediaStatus = 'Stopped'
  private started = false
  private failed = false
  private handler: ((action: MediaAction) => void) | null = null

  constructor(private readonly enabled = true) {}

  onAction(handler: (action: MediaAction) => void): void {
    this.handler = handler
  }

  /** Safe to call on every change: the bridge is started once and survives stops. */
  setStatus(status: MediaStatus): void {
    this.status = status
    if (!this.enabled) {
      return
    }
    if (status !== 'Stopped') {
      void this.start()
    }
    this.write({ status })
  }

  async start(): Promise<void> {
    if (this.started || this.failed) {
      return
    }
    this.started = true
    try {
      this.dir = await mkdtemp(join(tmpdir(), 'read-aloud-mpris-'))
      const path = join(this.dir, 'bridge.sock')
      const server = createServer((socket) => this.accept(socket))
      server.on('error', () => this.giveUp())
      await new Promise<void>((resolve) => server.listen(path, resolve))
      this.server = server
      const child = spawn('python3', [BRIDGE, '--socket', path], { stdio: ['ignore', 'ignore', 'pipe'] })
      running.add(child)
      this.child = child
      let complaint = ''
      child.stderr?.on('data', (chunk: Buffer) => {
        complaint = `${complaint}${chunk.toString()}`.slice(-600)
      })
      child.once('error', () => this.giveUp())
      child.once('exit', (code) => {
        running.delete(child)
        if (this.child === child) {
          this.child = null
          this.client = null
        }
        // Python without Gio, or no session bus, is not an error worth a notification: reading
        // works, it just does not duck. Say it once in the plugin log.
        if (code !== 0) {
          this.failed = true
          this.complain(complaint)
        }
      })
    } catch (error) {
      this.failed = true
      this.complain(error instanceof Error ? error.message : String(error))
    }
  }

  private complain(message: string): void {
    const text = message.trim()
    if (text) {
      console.error(`read-aloud: media session unavailable: ${text}`)
    }
  }

  private accept(socket: Socket): void {
    this.client?.destroy()
    this.client = socket
    socket.setEncoding('utf8')
    let buffer = ''
    socket.on('data', (chunk: string) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) {
          continue
        }
        try {
          const message = JSON.parse(line) as { action?: MediaAction | 'hello' }
          if (message.action === 'hello') {
            this.write({ status: this.status })
          } else if (message.action) {
            this.handler?.(message.action)
          }
        } catch {
          // A half-written line is not worth a crash.
        }
      }
    })
    socket.on('error', () => undefined)
    socket.on('close', () => {
      if (this.client === socket) {
        this.client = null
      }
    })
    socket.write(`${JSON.stringify({ status: this.status })}\n`)
  }

  private write(message: { status?: MediaStatus; quit?: boolean }): void {
    if (this.client && !this.client.destroyed) {
      this.client.write(`${JSON.stringify(message)}\n`)
    }
  }

  private giveUp(): void {
    this.failed = true
    this.client?.destroy()
    this.client = null
    if (this.server) {
      this.server.close()
      this.server = null
    }
    if (this.dir) {
      void rm(this.dir, { recursive: true, force: true }).catch(() => undefined)
      this.dir = null
    }
  }

  async stop(): Promise<void> {
    this.write({ quit: true })
    const child = this.child
    this.child = null
    if (child) {
      running.delete(child)
      child.kill('SIGTERM')
    }
    this.giveUp()
  }
}
