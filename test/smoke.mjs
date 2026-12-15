/**
 * Offline smoke test for dsh-command-palette/client.js.
 *
 * Stubs the module loader, React, and the DSH client services, then drives the
 * installed keydown handler and the overlay component to prove: rows build,
 * ordering is finished(oldest first) then running, filtering works, and Enter
 * dispatches the highlighted row.
 */
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

// ---- browser stubs -------------------------------------------------------
class Element {
  closest() { return null }
}
globalThis.Element = Element

let captured
const handlers = []
globalThis.window = {
  __ModuleLoader__: { load: (entry) => { captured = entry } },
  addEventListener: (type, fn) => { if (type === 'keydown') handlers.push(fn) },
  removeEventListener: (type, fn) => { const index = handlers.indexOf(fn); if (index >= 0) handlers.splice(index, 1) },
}
const storage = new Map()
globalThis.localStorage = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => { storage.set(key, String(value)) },
  removeItem: key => { storage.delete(key) },
}
const activeElement = new Element()
activeElement.focus = () => {}
globalThis.document = { activeElement, querySelector: () => null }

// ---- react stub ----------------------------------------------------------
const react = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useReducer: () => [0, () => {}],
  useEffect: () => {},
  useRef: () => ({ current: null }),
}
const requireImpl = (specifier) => {
  if (specifier === 'react') return react
  throw new Error(`unexpected require: ${specifier}`)
}

// ---- DSH client service stubs -------------------------------------------
const now = Date.now()
const sessions = {
  list: {
    getSnapshot: () => ({
      ids: ['s-old', 's-new', 's-live', 's-blank', 's-archived', 's-child'],
      byId: {
        's-old': { displayTitle: 'old session', updatedAt: now - 86400000 * 30, running: false, blank: false, cwd: '/tmp/example/proj/old', retainedBy: {} },
        's-new': { displayTitle: 'new session', updatedAt: now - 60000, running: false, blank: false, cwd: '/tmp/example/proj/new', retainedBy: { mainView: 1 } },
        's-live': { displayTitle: 'live session', updatedAt: now - 5000, running: true, blank: false, cwd: '/tmp/example/proj/live', retainedBy: {} },
        's-blank': { displayTitle: 'blank', updatedAt: now, running: false, blank: true, retainedBy: {} },
        's-archived': { displayTitle: 'archived', updatedAt: now - 1000, running: false, blank: false, retainedBy: {} },
        's-child': { displayTitle: 'child agent', updatedAt: now - 900, running: false, origin: 'subagent', blank: false, retainedBy: {} },
      },
    }),
  },
}
const workspaces = {
  list: {
    getSnapshot: () => ({
      archivedSessionIds: ['s-archived'],
      items: [
        { workspaceId: 'w-current', path: '/tmp/example/proj', title: 'proj' },
        { workspaceId: 'w-other', path: '/tmp/example/other', title: 'other' },
      ],
    }),
  },
  create: async ({ path }) => ({ workspaceId: `w-${path}`, path, title: path, sessionIds: [] }),
}

const registered = []
const slots = {
  entries: (key) => {
    if (key === 'main') return [{ options: { key: 'conversation' } }, { options: { key: 'plugins' } }]
    if (key.endsWith('.directoryFlow')) return [{}]
    return [{ options: { id: 'plugins', label: () => '플러그인' } }]
  },
  inject: (key, callback) => { callback(); return () => {} },
  register: (options, component) => { registered.push({ options, component }); return () => {} },
}

const statusMap = new Map([
  ['s-old', { running: false, pendingInteraction: undefined, completionUnread: true }],
  ['s-live', { running: true, pendingInteraction: undefined, completionUnread: false }],
])
const opened = []
const commandEntry = (id, label) => ({ id, label, aliases: [], keys: [], aria: undefined, binding: null, modified: false, conflicts: [], issue: null })
const shortcuts = {
  catalog: {
    getSnapshot: () => [
      commandEntry('session.new', '새 세션'),
      commandEntry('settings.open', '설정'),
      commandEntry('sidebar.left.toggle', '왼쪽 사이드바 토글'),
    ],
  },
  registry: { invoke: (id, context) => opened.push(['invoke', id, context.region, context.modal]) },
}
const ctx = {
  shortcuts,
  sessions,
  workspaces,
  slots,
  uiWorkspace: {
    openSession: (id) => opened.push(['open', id]),
    startSession: () => opened.push(['new']),
    openWorkspace: (id) => { opened.push(['workspace', id]); return Promise.resolve() },
    forkSession: (id) => { opened.push(['fork', id]); return Promise.resolve(id) },
    pickDirectory: async () => '/tmp/example/picked',
  },
  layout: {
    selectPanel: (id) => opened.push(['panel', id]),
    toggleSidebar: () => opened.push(['sidebar']),
    panelInfo: { getSnapshot: () => ({ activePanelId: null }) },
  },
  uiSession: { sessionStatus: { getSnapshot: () => statusMap } },
  sidebarRight: {
    openTab: (kind) => opened.push(['tab', kind]),
    toggleExpanded: () => opened.push(['right']),
  },
  sidebarRightTabs: {
    guide: () => [
      { providerId: 'p', id: 'files', kind: 'file', title: () => '파일' },
      { providerId: 'p', id: 'browser', kind: 'browser', title: () => '브라우저' },
    ],
  },
  effect: (fn) => { const dispose = fn(); return () => { if (typeof dispose === 'function') dispose() } },
}

// ---- helpers -------------------------------------------------------------
/** Flatten a stubbed element tree into row elements in document order. */
function collectRows(node, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const child of node) collectRows(child, out); return out }
  if (node.props !== undefined && node.props !== null && node.props.row !== undefined) out.push(node.props.row)
  for (const child of node.children ?? []) collectRows(child, out)
  return out
}
/** Find the first input element in the tree. */
function findInput(node) {
  if (node === null || node === undefined || typeof node !== 'object') return undefined
  if (Array.isArray(node)) { for (const child of node) { const hit = findInput(child); if (hit !== undefined) return hit } return undefined }
  if (node.type === 'input') return node
  for (const child of node.children ?? []) { const hit = findInput(child); if (hit !== undefined) return hit }
  return undefined
}
const press = (patch) => {
  const event = {
    code: 'KeyK', key: 'k', ctrlKey: true, altKey: false, shiftKey: false,
    repeat: false, isComposing: false, metaKey: false, target: new Element(),
    preventDefault() { this.prevented = true }, stopPropagation() { this.stopped = true },
    stopImmediatePropagation() { this.immediateStopped = true },
    ...patch,
  }
  handlers[0](event)
  return event
}
const render = () => registered[0].component()

// ---- run -----------------------------------------------------------------
new Function(source)()
assert.ok(captured, 'bundle registered a factory')
assert.equal(captured.id, '@local/dsh-command-palette')

const plugin = captured.factory(requireImpl)
plugin.apply(ctx)
assert.equal(handlers.length, 1, 'one keydown listener installed')
assert.equal(registered.length, 1, 'one overlay entry registered')
assert.equal(registered[0].options.name, 'shell.overlay')

assert.equal(render(), null, 'closed palette renders nothing')

const open = press({})
assert.equal(open.prevented, true, 'opening consumes the chord')

const tree = render()
const rows = collectRows(tree)
const titles = rows.map(row => row.title)
assert.deepEqual(titles.slice(0, 3), ['old session', 'new session', 'live session'],
  'unseen completion first, then seen completions, then running')
assert.equal(rows[0].status, 'done', 'unseen completion keeps the sidebar dot')
assert.equal(rows[1].status, undefined, 'a seen completion shows no dot')
assert.equal(rows[2].status, 'ongoing', 'a running session shows the ongoing dot')
assert.ok(titles.includes('플러그인'), 'panel row uses the panellist label')
assert.ok(titles.includes('파일') && titles.includes('브라우저'), 'right-sidebar tab guide contributes rows')
assert.ok(titles.includes('새 세션'), 'command rows present')
assert.equal(titles.filter(title => title === '새 세션').length, 1, 'no duplicate for a command row')
assert.deepEqual(titles.slice(0, 2), ['old session', 'new session'],
  'finished-and-waiting sessions keep the top of the list')
assert.ok(titles.includes('설정'), 'settings command row present')
const settingsRow = rows.find(row => row.title === '설정')
assert.ok(settingsRow, 'settings row found')
settingsRow.run()
assert.deepEqual(opened[opened.length - 1], ['invoke', 'settings.open', 'page', null],
  'command rows invoke the registry like a menu selection')
assert.ok(titles.includes('＋ 워크스페이스 추가 (폴더 열기)'), 'workspace add row present')
assert.ok(titles.includes('other'), 'other workspace row present')
assert.ok(!titles.includes('proj'), 'the current workspace is skipped')
assert.ok(!titles.includes('blank') && !titles.includes('archived') && !titles.includes('child agent'),
  'blank, archived, and subagent rows are excluded')

// The workspace-add row runs the picker, registers the Workspace, then opens it.
const addRow = rows.find(row => row.title.startsWith('＋'))
assert.ok(addRow, 'workspace add row found')
addRow.run()
await new Promise(resolve => setTimeout(resolve, 0))
assert.ok(opened.some(entry => entry[0] === 'workspace' && entry[1] === 'w-/tmp/example/picked'),
  'workspace add registers and opens the picked directory')

// Filter through the rendered input's onChange.
const input = findInput(tree)
assert.ok(input, 'search input rendered')
input.props.onChange({ target: { value: 'live' } })
assert.deepEqual(collectRows(render()).map(row => row.title), ['live session'], 'query filters rows')
input.props.onChange({ target: { value: '' } })

// Enter runs the highlighted row (index 0 => oldest finished session).
press({ key: 'Enter', code: 'Enter', ctrlKey: false })
assert.deepEqual(opened[opened.length - 1], ['open', 's-old'], 'Enter opens the highlighted session')
assert.equal(render(), null, 'palette closes after running')

// Choosing a command through the palette's own path remembers it.
press({})
findInput(render()).props.onChange({ target: { value: '설정' } })
press({ key: 'Enter', code: 'Enter', ctrlKey: false })
assert.deepEqual(opened[opened.length - 1], ['invoke', 'settings.open', 'page', null],
  'the chosen command ran')

// A chosen row leads everything below the finished sessions.
press({})
const reopened = collectRows(render()).map(row => row.title)
assert.deepEqual(reopened.slice(0, 2), ['old session', 'new session'], 'finished sessions still lead')
assert.equal(reopened[2], '설정', 'the last chosen row leads the rest')
assert.equal(reopened.filter(title => title === '설정').length, 1, 'a chosen row appears once')
press({ key: 'Escape', code: 'Escape', ctrlKey: false })

// Reopen and close with Escape.
press({})
press({ key: 'Escape', code: 'Escape', ctrlKey: false })
assert.equal(render(), null, 'Escape closes')

// Guards: shift variant and composing input never open the palette.
const shifted = press({ shiftKey: true })
assert.notEqual(shifted.prevented, true)
const composing = press({ isComposing: true, key: 'Process' })
assert.notEqual(composing.prevented, true)
assert.equal(render(), null, 'guards leave the palette closed')

// Ctrl+Alt+K fallback opens.
press({ altKey: true })
assert.ok(render() !== null, 'Ctrl+Alt+K opens the fallback chord')

// The chord toggles the palette closed as well, so a swallowed Escape cannot trap it.
if (render() !== null) press({ key: 'Escape', code: 'Escape', ctrlKey: false })
press({})
assert.ok(render() !== null, 'palette opened for the toggle check')
press({})
assert.equal(render(), null, 'Ctrl+K closes an open palette')

// Escape closes even while an IME composition is open.
press({})
assert.ok(render() !== null, 'palette reopened')
press({ key: 'Escape', code: 'Escape', ctrlKey: false, isComposing: true })
assert.equal(render(), null, 'Escape closes during composition')

console.log('smoke ok — rows:', titles.length)
