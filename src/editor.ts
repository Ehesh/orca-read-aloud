/** The Listen view: the file on the left, the transport on the right.
 *
 *  Listening and reading used to take turns, which is wrong for the way this is used: read the
 *  file, pause, type a note, play on. So the text stays editable here — this is the same document,
 *  not a copy — and the right-hand column shows the whole chunk being spoken, word for word. The
 *  audio itself lives in the worker, so switching back to Source keeps it playing. */

import type { ControlAction, PlayerState } from './protocol'
import { splitUtf8 } from './text'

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
  // Text typed here is the file. An outside write (an agent, or the Source view) wins over
  // untouched text, and never over a sentence being typed right now.
  merge: (base, outside, mine) => (mine === base ? outside : mine),
})

const styles = `
  :root { color-scheme: light dark; }
  * { scrollbar-width: thin; scrollbar-color: var(--orca-muted) transparent; }
  body {
    margin: 0; height: 100vh; display: flex; overflow: hidden;
    font: 14px/1.5 ui-sans-serif, system-ui, sans-serif;
    color: var(--orca-foreground); background: var(--orca-background);
  }
  .source { flex: 1; min-width: 0; display: flex; border-right: 1px solid var(--orca-card); }
  textarea {
    width: 100%; height: 100%; box-sizing: border-box; border: 0; resize: none; outline: none;
    padding: 26px 30px 40vh; background: transparent; color: inherit;
    font: 14px/1.65 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; tab-size: 2;
  }
  textarea[readonly] { opacity: .75; }
  .side { width: 380px; flex: none; box-sizing: border-box; padding: 22px 24px;
    display: flex; flex-direction: column; gap: 16px; }
  .status { display: flex; align-items: baseline; gap: 8px; font-size: 11px; letter-spacing: .09em;
    text-transform: uppercase; color: var(--orca-muted-foreground); }
  .status strong { font-weight: 600; letter-spacing: .04em; color: var(--orca-foreground); }
  .lang { margin-left: auto; letter-spacing: .04em; }
  .speech { flex: 1; overflow-y: auto; margin: 0; font: 400 19px/1.55 ui-serif, Georgia, serif;
    color: var(--orca-foreground); }
  .speech.quiet { font: 400 14px/1.6 ui-sans-serif, system-ui, sans-serif; color: var(--orca-muted-foreground); }
  .bar { height: 3px; border-radius: 2px; background: var(--orca-card); overflow: hidden; flex: none; }
  .bar > i { display: block; height: 100%; width: 0; background: var(--orca-primary); transition: width .25s; }
  .row { display: flex; align-items: center; gap: 8px; }
  select { font: inherit; font-size: 12px; color: var(--orca-card-foreground); background: var(--orca-card);
    border: 1px solid var(--orca-muted); border-radius: 9px; padding: 7px 9px; cursor: pointer;
    max-width: 100%; text-overflow: ellipsis; }
  select:focus-visible { outline: 2px solid var(--orca-primary); outline-offset: 2px; }
  .pick { display: flex; align-items: center; gap: 8px; font-size: 11px; letter-spacing: .04em;
    color: var(--orca-muted-foreground); }
  .pick select { flex: 1; min-width: 0; }
  .pick .speed { flex: none; width: 74px; }
  button { font: inherit; color: var(--orca-card-foreground); background: var(--orca-card);
    border: 1px solid var(--orca-muted); border-radius: 9px; padding: 9px 14px; cursor: pointer;
    display: inline-flex; align-items: center; gap: 8px; }
  button:hover { background: var(--orca-secondary); }
  button.main { background: var(--orca-primary); color: var(--orca-background); border-color: transparent;
    padding: 10px 20px; font-weight: 600; }
  button.main:hover { filter: brightness(1.08); }
  button.icon { padding: 9px 11px; font-size: 14px; line-height: 1; }
  button:focus-visible { outline: 2px solid var(--orca-primary); outline-offset: 2px; }
  .spacer { flex: 1; }
  .file:not(:empty) { margin-right: 10px; }
  .meta { display: flex; align-items: baseline; gap: 8px; font-size: 11px; color: var(--orca-muted-foreground); }
  .error { font-size: 12px; color: var(--orca-foreground); background: var(--orca-card);
    border-left: 3px solid #d9534f; border-radius: 4px; padding: 9px 11px; white-space: pre-wrap; }
  .error:empty { display: none; }
`

const area = el('textarea', {
  spellcheck: false,
  'aria-label': 'The document being read',
} as Partial<HTMLTextAreaElement>)
area.value = doc.value
area.readOnly = doc.readOnly

const style = el('style', {}, [styles])
const statusText = el('strong', {}, ['Ready'])
const counter = el('span', {}, [''])
const langLabel = el('span', { class: 'lang' }, [''])
const speech = el('p', { class: 'speech quiet' }, ['Press play and this file is read to you.'])
const progress = el('i')
const playLabel = el('span', {}, ['Play'])
const play = el('button', { class: 'main', title: 'Play or pause (Space)' }, ['▶', playLabel])
const apple = /mac/i.test(navigator.userAgent)
const mod = apple ? '⌘⌥' : 'Ctrl+Alt'
const previous = el('button', { class: 'icon', title: `Previous paragraph (${mod}←)` }, ['‹'])
const next = el('button', { class: 'icon', title: `Next paragraph (${mod}→)` }, ['›'])
const restart = el('button', { class: 'icon', title: 'Start again from the top' }, ['↻'])
const stop = el('button', { class: 'icon', title: 'Stop reading' }, ['■'])
const unload = el('button', { class: 'icon', title: 'Unload: forget this file and what it has prepared' }, ['×'])
const engine = el('span', {}, [''])
const fileTag = el('span', { class: 'file' }, [''])
const hint = el('span', {}, [`${mod}R`])
const error = el('div', { class: 'error' }, [''])
const speed = el('select', { title: 'How fast it reads' } as Partial<HTMLSelectElement>)
for (const rate of [0.75, 1, 1.25, 1.5, 1.75, 2]) {
  speed.append(el('option', { value: String(rate) }, [rate === 1 ? '1×' : `${rate}×`]))
}
speed.value = '1'
const sectionPick = el('select', { title: 'Jump to a heading' } as Partial<HTMLSelectElement>)

play.onclick = () => void control('toggle')
previous.onclick = () => void control('prev-chunk')
next.onclick = () => void control('next-chunk')
speed.onchange = () => void setSpeed(Number(speed.value))
sectionPick.onchange = () => void jumpTo(Number(sectionPick.value))
restart.onclick = () => void control('restart')
stop.onclick = () => void control('stop')
unload.onclick = () => void release()

document.head.append(style)
document.body.append(
  el('div', { class: 'source' }, [area]),
  el('main', { class: 'side' }, [
    el('div', { class: 'status' }, [statusText, counter, langLabel]),
    speech,
    el('div', { class: 'bar' }, [progress]),
    el('div', { class: 'row' }, [play, previous, next, restart, stop, unload]),
    el('div', { class: 'pick' }, [speed, sectionPick]),
    el('div', { class: 'meta' }, [fileTag, engine, el('span', { class: 'spacer' }), hint]),
    error,
  ]),
)

let state: PlayerState | null = null
let settings: Record<string, unknown> = {}

/** Which voice the worker will use for a language, so the label matches what you hear. */
function describe(): void {
  const name = String(settings.engine ?? 'kokoro')
  const spanish = (state?.lang ?? '').toLowerCase().startsWith('es')
  const voice = String((spanish ? settings.voiceSpanish : settings.voiceEnglish) ?? '')
  engine.textContent = voice ? `${name} · ${voice}` : name
}

function render(next: PlayerState): void {
  state = next
  const busy = next.status === 'playing' || next.status === 'loading'
  statusText.textContent =
    next.status === 'playing' ? 'Reading' : next.status === 'paused' ? 'Paused' : next.status === 'loading' ? 'Preparing' : 'Ready'
  // Shown even when stopped: after choosing a place, "where am I" is the question.
  counter.textContent = next.total ? `${Math.min(next.index + 1, next.total)} / ${next.total}` : ''
  langLabel.textContent = next.total
    ? `${next.lang.toUpperCase()}${next.langSource === 'detected' ? ' · auto' : ''}`
    : ''
  langLabel.title =
    next.langSource === 'detected'
      ? 'Language detected from the text. Set `lang:` in the frontmatter to override it.'
      : next.langSource === 'frontmatter'
        ? 'Language from the file frontmatter.'
        : 'Language from settings.'
  playLabel.textContent = busy ? 'Pause' : next.status === 'paused' ? 'Resume' : 'Play'
  play.firstChild!.textContent = busy ? '❙❙' : '▶'
  progress.style.width = next.total ? `${Math.round((next.index / next.total) * 100)}%` : '0'
  // Only when the words came from a save in Orca's own editor rather than from this view.
  fileTag.textContent = next.file ? (next.file.split('/').pop() ?? next.file) : ''
  fileTag.title = next.file ?? ''
  error.textContent = next.error ?? ''
  if (next.speed && Number(speed.value) !== next.speed) {
    speed.value = String(next.speed)
  }
  // The headings change with the text, so the list is rebuilt only when they actually differ.
  const wanted = next.sections.map((section) => `${section.index}:${section.title}`).join('|')
  if (sectionPick.dataset.signature !== wanted) {
    sectionPick.dataset.signature = wanted
    sectionPick.replaceChildren(
      ...next.sections.map((section) => el('option', { value: String(section.index) }, [section.title])),
    )
  }
  const here = next.sections.reduce((at, section) => (section.index <= next.index ? section.index : at), 0)
  sectionPick.value = String(here)
  if (next.speaking) {
    speech.textContent = next.speaking
    speech.classList.remove('quiet')
  } else {
    speech.textContent = 'Press play and this file is read to you.'
    speech.classList.add('quiet')
  }
  document.title = busy || next.status === 'paused' ? `Listening — ${next.index + 1}/${next.total}` : 'Listen'
  describe()
}

/** Orca refuses any single plugin message over 65 KB, and a thesis chapter is nearly twice that,
 *  so the document travels in pieces of at most 48 KB of UTF-8. */
const PART_BYTES = 48_000

/** The worker reads the newest text it was given; this keeps that text current without waiting
 *  for a keystroke to reach it. */
let pending: ReturnType<typeof setTimeout> | null = null
let uploads = 0

async function send(text: string): Promise<void> {
  const pieces = splitUtf8(text, PART_BYTES)
  const id = `${Date.now()}-${++uploads}`
  let state: PlayerState | null = null
  for (let index = 0; index < pieces.length; index++) {
    state = await orca.plugin.request('readAloud.docPart', {
      id,
      part: index,
      of: pieces.length,
      text: pieces[index],
    })
  }
  if (state) {
    render(state)
  }
}

/** `background` sends wait for a pause in typing and retry while the plugin is still being
 *  approved; `now` sends immediately and once, because a control press must not wait. */
function push(now = false, background = true): Promise<void> {
  if (pending) {
    clearTimeout(pending)
    pending = null
  }
  const attempt = (left: number): void => {
    void send(doc.value).catch((cause: unknown) => {
      error.textContent = cause instanceof Error ? cause.message : String(cause)
      // A plugin still waiting for approval refuses every call; it becomes reachable a moment
      // later, and a tab that gave up would read the previous file for the rest of the day.
      if (left > 0) {
        pending = setTimeout(() => attempt(left - 1), 400)
      }
    })
  }
  if (now) {
    return send(doc.value).catch((cause: unknown) => {
      error.textContent = cause instanceof Error ? cause.message : String(cause)
    })
  }
  pending = setTimeout(() => attempt(background ? 6 : 0), 300)
  return Promise.resolve()
}

async function setSpeed(rate: number): Promise<void> {
  try {
    render(await orca.plugin.request('readAloud.speed', { speed: rate }))
  } catch (cause) {
    error.textContent = cause instanceof Error ? cause.message : String(cause)
  }
}

/** Let go of the document, so a closed tab does not leave words loaded and a play button that
 *  still works. The status bar goes back to "Read". */
async function release(): Promise<void> {
  try {
    render(await orca.plugin.request('readAloud.unload'))
    speech.textContent = 'Nothing loaded. Press play and this file is read to you.'
    speech.classList.add('quiet')
  } catch (cause) {
    error.textContent = cause instanceof Error ? cause.message : String(cause)
  }
}

async function jumpTo(index: number): Promise<void> {
  // Chunk numbers come from the text the worker has; hand it the newest text first.
  await push(true, false)
  try {
    render(await orca.plugin.request('readAloud.seek', { index }))
  } catch (cause) {
    error.textContent = cause instanceof Error ? cause.message : String(cause)
  }
}

async function control(action: ControlAction): Promise<void> {
  // The document must land before the press, or play starts on the words from the last file.
  await push(true, false)
  try {
    render(await orca.plugin.request('readAloud.control', { action }))
  } catch (cause) {
    error.textContent = cause instanceof Error ? cause.message : String(cause)
  }
}

area.addEventListener('input', () => {
  doc.change(area.value)
  push()
})

document.addEventListener('keydown', (event) => {
  const target = event.target as HTMLElement | null
  const typing = Boolean(target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)))
  if (event.altKey && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
    event.preventDefault()
    void control(event.key === 'ArrowRight' ? 'next-chunk' : 'prev-chunk')
    return
  }
  // In the text area the space bar is a space bar: only the editor itself gets the shortcut.
  if (typing) {
    return
  }
  if (event.code === 'Space' || event.key === ' ') {
    event.preventDefault()
    void control('toggle')
  }
})

doc.onReplace((value) => {
  // The file changed outside (an agent wrote it, or the Source view did): the new text becomes
  // what it reads. The caret is kept where it was so typing is not interrupted.
  if (value !== area.value) {
    const at = area.selectionStart
    area.value = value
    area.setSelectionRange(Math.min(at, value.length), Math.min(at, value.length))
  }
  push()
})

orca.plugin.on('readAloud.state', render)

// Clicking into this view means the person wants this file: take the reader back from whatever
// other tab handed it words last.
window.addEventListener('focus', () => push(true))

const refreshSettings = async (): Promise<void> => {
  settings = await orca.settings.get()
  describe()
}
await refreshSettings()
orca.settings.onDidChange(() => void refreshSettings())

// Opening this view must not steal the worker away from a tab that is already reading: borrow
// the state it has, and only hand over this file when the worker has nothing at all.
async function adopt(attempt = 0): Promise<void> {
  try {
    const current = await orca.plugin.request('readAloud.state')
    render(current)
    if (!current.total) {
      push(true)
    }
  } catch (cause) {
    error.textContent = cause instanceof Error ? cause.message : String(cause)
    if (attempt < 6) {
      setTimeout(() => void adopt(attempt + 1), 400)
    }
  }
}
await adopt()

// After a worker reload (or a restart) nothing is loaded any more: put this file back.
setInterval(() => {
  if (!state || state.total) {
    return
  }
  orca.plugin
    .request('readAloud.state')
    .then((current) => (current.total ? render(current) : push(true)))
    .catch(() => undefined)
}, 5000)
