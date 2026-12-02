/** The Listen view: a transport for the file open beside it. It only shows the document and
 *  forwards it to the worker; the audio and its state live in the worker so this frame can close. */

import type { PlayerState } from './protocol'

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  const { class: className, ...rest } = props
  if (className) {
    node.className = className
  }
  Object.assign(node, rest)
  node.append(...children)
  return node
}

const api = orca.document
if (!api) {
  throw new Error('the Listen view runs as a custom editor')
}
const doc = await api.session<string>({
  // This view never edits: an outside write simply becomes what it reads.
  merge: (_base, outside, mine) => (mine === _base ? outside : mine),
})

const styles = `
  :root { color-scheme: light dark; }
  body {
    margin: 0;
    height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    font: 14px/1.5 ui-sans-serif, system-ui, sans-serif;
    color: var(--orca-foreground);
    background: var(--orca-background);
  }
  main { width: min(760px, 88vw); display: flex; flex-direction: column; gap: 22px; }
  .status { display: flex; align-items: baseline; gap: 10px; font-size: 12px; letter-spacing: .08em;
    text-transform: uppercase; color: var(--orca-muted-foreground); }
  .status strong { font-weight: 600; letter-spacing: .04em; color: var(--orca-foreground); }
  .excerpt { font: 400 26px/1.45 ui-serif, Georgia, serif; margin: 0; min-height: 4.4em;
    max-height: 4.4em; overflow: hidden; color: var(--orca-foreground); }
  .excerpt.quiet { font: 400 15px/1.6 ui-sans-serif, system-ui, sans-serif; color: var(--orca-muted-foreground); }
  .bar { height: 3px; border-radius: 2px; background: var(--orca-card); overflow: hidden; }
  .bar > i { display: block; height: 100%; width: 0; background: var(--orca-primary); transition: width .25s; }
  .row { display: flex; align-items: center; gap: 10px; }
  button { font: inherit; color: var(--orca-card-foreground); background: var(--orca-card);
    border: 1px solid var(--orca-muted); border-radius: 9px; padding: 9px 16px; cursor: pointer;
    display: inline-flex; align-items: center; gap: 8px; }
  button:hover { background: var(--orca-secondary); }
  button.main { background: var(--orca-primary); color: var(--orca-background); border-color: transparent;
    padding: 11px 24px; font-weight: 600; }
  button.main:hover { filter: brightness(1.08); }
  button:focus-visible { outline: 2px solid var(--orca-primary); outline-offset: 2px; }
  .spacer { flex: 1; }
  .hint, .engine { font-size: 12px; color: var(--orca-muted-foreground); }
  .error { font-size: 13px; color: var(--orca-foreground); background: var(--orca-card);
    border-left: 3px solid #d9534f; border-radius: 4px; padding: 10px 12px; white-space: pre-wrap; }
  .error:empty { display: none; }
`

const style = el('style', {}, [styles])
const statusText = el('strong', {}, ['Ready'])
const counter = el('span', {}, [''])
const excerpt = el('p', { class: 'excerpt quiet' }, ['Press play and this file is read to you.'])
const progress = el('i')
const playLabel = el('span', {}, ['Play'])
const play = el('button', { class: 'main', title: 'Play or pause (Space)' }, ['▶', playLabel])
const restart = el('button', { title: 'Start again from the top' }, ['↻', el('span', {}, ['Restart'])])
const stop = el('button', { title: 'Stop reading' }, ['■', el('span', {}, ['Stop'])])
const engine = el('span', { class: 'engine' }, [''])
const error = el('div', { class: 'error' }, [''])

play.onclick = () => void control('toggle')
restart.onclick = () => void control('restart')
stop.onclick = () => void control('stop')

const main = el('main', {}, [
  el('div', { class: 'status' }, [statusText, counter]),
  excerpt,
  el('div', { class: 'bar' }, [progress]),
  el('div', { class: 'row' }, [play, restart, stop, el('span', { class: 'spacer' }), engine]),
  el('div', { class: 'hint' }, ['Space plays and pauses. ⌘⌥R works from anywhere in Orca.']),
  error,
])
document.head.append(style)
document.body.append(main)

let state: PlayerState | null = null

function render(next: PlayerState): void {
  state = next
  const busy = next.status === 'playing' || next.status === 'loading'
  statusText.textContent =
    next.status === 'playing' ? 'Reading' : next.status === 'paused' ? 'Paused' : next.status === 'loading' ? 'Preparing' : 'Ready'
  counter.textContent =
    next.status === 'idle' || !next.total ? '' : `${Math.min(next.index + 1, next.total)} / ${next.total}`
  playLabel.textContent = busy ? 'Pause' : next.status === 'paused' ? 'Resume' : 'Play'
  play.firstChild!.textContent = busy ? '❙❙' : '▶'
  progress.style.width = next.total ? `${Math.round((next.index / next.total) * 100)}%` : '0'
  error.textContent = next.error ?? ''
  if (next.excerpt) {
    excerpt.textContent = next.excerpt
    excerpt.classList.remove('quiet')
  } else {
    excerpt.textContent = 'Press play and this file is read to you.'
    excerpt.classList.add('quiet')
  }
  document.title = busy || next.status === 'paused' ? `Listening — ${next.index + 1}/${next.total}` : 'Listen'
}

/** The worker reads the newest text it was given; this keeps that text current without waiting
 *  for a keystroke to reach it. */
let pending: ReturnType<typeof setTimeout> | null = null
function push(now = false): void {
  if (pending) {
    clearTimeout(pending)
    pending = null
  }
  const send = (): void => {
    pending = null
    orca.plugin
      .request('readAloud.doc', { text: doc.value })
      .then(render)
      .catch((cause: unknown) => {
        error.textContent = cause instanceof Error ? cause.message : String(cause)
      })
  }
  if (now) {
    send()
  } else {
    pending = setTimeout(send, 300)
  }
}

async function control(action: 'toggle' | 'play' | 'pause' | 'stop' | 'restart'): Promise<void> {
  push(true)
  try {
    render(await orca.plugin.request('readAloud.control', { action }))
  } catch (cause) {
    error.textContent = cause instanceof Error ? cause.message : String(cause)
  }
}

document.addEventListener('keydown', (event) => {
  const target = event.target as HTMLElement | null
  if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) {
    return
  }
  if (event.code === 'Space' || event.key === ' ') {
    event.preventDefault()
    void control('toggle')
  }
})

doc.onReplace(() => {
  // The file changed outside (an agent wrote it): the new text becomes what it reads.
  push()
})

orca.plugin.on('readAloud.state', render)

const settings = await orca.settings.get()
const voice = String(settings.voiceEnglish ?? '')
engine.textContent = `${String(settings.engine ?? 'kokoro')}${voice ? ` · ${voice}` : ''}`
orca.settings.onDidChange(() => void orca.settings.get().then((next) => {
  engine.textContent = `${String(next.engine ?? 'kokoro')}${next.voiceEnglish ? ` · ${String(next.voiceEnglish)}` : ''}`
}))

push(true)
render(await orca.plugin.request('readAloud.state'))
