import { homedir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, test } from 'orca/testing'
import { commandFor, expandHome, type VoiceSettings } from './engine'

const kokoro: VoiceSettings = {
  engine: 'kokoro',
  kokoroCommand: '~/.local/bin/read-aloud-kokoro',
  engineCommand: '',
  voice: 'af_heart',
  lang: 'en-us',
  speed: 1,
}

describe('commandFor', () => {
  test('expands the home shortcut and quotes every path', () => {
    const command = commandFor(kokoro, '/tmp/read aloud/part 0.txt', '/tmp/read aloud/part 0.wav')
    assert.equal(command.startsWith(`'${join(homedir(), '.local/bin/read-aloud-kokoro')}'`), true)
    assert.equal(command.includes("'/tmp/read aloud/part 0.txt'"), true)
    assert.equal(command.includes("'/tmp/read aloud/part 0.wav'"), true)
  })

  test('passes the voice, language and speed the settings chose', () => {
    const command = commandFor({ ...kokoro, voice: 'em_alex', lang: 'es', speed: 1.25 }, '/tmp/a.txt', '/tmp/a.wav')
    assert.equal(command.includes("--voice 'em_alex'"), true)
    assert.equal(command.includes("--lang 'es'"), true)
    assert.equal(command.includes('--speed 1.25'), true)
  })

  test('presets are templates too: piper, espeak-ng and edge-tts', () => {
    const piper = commandFor({ ...kokoro, engine: 'piper', voice: '/models/es.onnx' }, '/tmp/a.txt', '/tmp/a.wav')
    assert.equal(piper.includes("--model '/models/es.onnx'"), true)
    assert.equal(piper.includes('< \'/tmp/a.txt\''), true)
    const espeak = commandFor({ ...kokoro, engine: 'espeak-ng', speed: 1.5 }, '/tmp/a.txt', '/tmp/a.wav')
    assert.equal(espeak.includes('-s 263'), true)
    const edge = commandFor({ ...kokoro, engine: 'edge-tts', voice: 'es-MX-DaliaNeural' }, '/tmp/a.txt', '/tmp/a.wav')
    assert.equal(edge.includes("--file '/tmp/a.txt'"), true)
  })

  test('a custom command gets the placeholders and keeps unknown ones visible', () => {
    const command = commandFor(
      { ...kokoro, engine: 'custom', engineCommand: 'my-tts {voice} --out {out} {unknown}' },
      '/tmp/a.txt',
      '/tmp/a.wav',
    )
    assert.equal(command, `my-tts 'af_heart' --out '/tmp/a.wav' {unknown}`)
  })

  test('a custom engine with no command says what to do instead of running nothing', () => {
    assert.throws(() => commandFor({ ...kokoro, engine: 'custom' }, '/tmp/a.txt', '/tmp/a.wav'), /Custom engine/)
  })

  test('expandHome leaves absolute paths alone', () => {
    assert.equal(expandHome('/usr/bin/mpv'), '/usr/bin/mpv')
    assert.equal(expandHome('~'), homedir())
  })
})
