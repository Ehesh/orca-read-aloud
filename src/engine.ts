/** One adapter over every voice engine: a shell command that turns a text file into a wav.
 *  Presets are just templates, so "custom" is not a special case — it is the same code path. */

import { spawn } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const ENGINES = ['kokoro', 'piper', 'espeak-ng', 'edge-tts', 'custom'] as const
export type EngineName = (typeof ENGINES)[number]

export type VoiceSettings = {
  engine: EngineName
  kokoroCommand: string
  engineCommand: string
  voice: string
  lang: string
  speed: number
}

const TEMPLATES: Record<Exclude<EngineName, 'custom'>, string> = {
  kokoro: '{kokoro} --in {in} --out {out} --voice {voice} --lang {lang} --speed {speed}',
  piper: 'piper --model {voice} --output_file {out} < {in}',
  'espeak-ng': 'espeak-ng -v {lang} -s {rate} -w {out} < {in}',
  'edge-tts': 'edge-tts --voice {voice} --file {in} --write-media {out}',
}

export function expandHome(path: string): string {
  if (path === '~') {
    return homedir()
  }
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
}

const quoted = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`

/** The command line for one chunk. Every value from settings is shell-quoted; the numeric
 *  placeholders are not, so a template can pass them to flags that want a bare number. */
export function commandFor(settings: VoiceSettings, input: string, output: string): string {
  const template = settings.engine === 'custom' ? settings.engineCommand.trim() : TEMPLATES[settings.engine]
  if (!template) {
    throw new Error('The Custom engine has no command. Set "Custom engine command" in Read Aloud settings.')
  }
  const values: Record<string, string> = {
    in: quoted(input),
    out: quoted(output),
    voice: quoted(settings.voice),
    lang: quoted(settings.lang),
    kokoro: quoted(expandHome(settings.kokoroCommand)),
    speed: String(settings.speed),
    rate: String(Math.round(175 * settings.speed)),
  }
  return template.replace(/\{(\w+)\}/g, (whole: string, key: string) => values[key] ?? whole)
}

/** Runs the engine and rejects with the tail of its stderr, which is what the user needs to see
 *  when a model is missing or a voice name is wrong. */
export async function synthesize(
  command: string,
  text: string,
  input: string,
  signal?: AbortSignal,
): Promise<void> {
  await writeFile(input, text, 'utf8')
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, { shell: true, stdio: ['pipe', 'ignore', 'pipe'] })
    let stderr = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), 180_000)
    const abort = (): void => void child.kill('SIGKILL')
    signal?.addEventListener('abort', abort, { once: true })
    const done = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
    child.stderr?.on('data', (data: Buffer) => {
      stderr = (stderr + data.toString()).slice(-800)
    })
    child.on('error', (error) => {
      done()
      reject(error)
    })
    child.on('close', (code) => {
      done()
      if (signal?.aborted) {
        reject(new Error('stopped'))
        return
      }
      if (code === 0) {
        resolve()
        return
      }
      reject(new Error(stderr.trim() || `${command.split(' ')[0]} exited with code ${code}`))
    })
    // Engines that read stdin (piper, espeak-ng) get the text both ways; the rest use {in}.
    child.stdin?.end(text)
  })
}
