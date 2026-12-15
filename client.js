/**
 * Ctrl+K quick switch for the DSH Web GUI.
 *
 * One capture-phase keydown listener and one `shell.overlay` entry. The palette
 * is a local command surface: DSH's shortcut engine only admits three
 * combinations in a Linux browser, so this plugin owns its own key handling
 * instead of registering a command.
 *
 * Rows come from three public client services — sessions, main panels and the
 * right-sidebar tab guide — plus the two actions that need no extra state.
 * Session rows are grouped: finished sessions first, oldest completion first,
 * then the sessions still running, most recently active first.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-command-palette',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** The product's own status dot, so the palette reads like the sidebar. */
    const primitives = (() => {
      try { return require('@deepseek-ai/dsh-client-ui-primitives') } catch (_error) { return null }
    })()
    const StateDot = primitives === null ? undefined : primitives.StateDot

    /** Visible copy. Kept in one place; this bundle is a personal plugin. */
    const STR = {
      placeholder: '세션 · 페이지 · 동작 검색',
      done: '완료',
      running: '실행 중',
      workspaces: '워크스페이스',
      pages: '페이지',
      commands: '명령',
      actions: '동작',
      empty: '일치하는 항목이 없습니다',
      hint: 'v20 · ↑↓ Enter · Ctrl+K 닫기 (Esc 는 IME 영문 전환)',
      newSession: '새 세션',
      toggleSidebar: '왼쪽 사이드바 접기/펼치기',
      conversation: '대화로 돌아가기',
      rightPane: '오른쪽 패널',
      current: '현재',
      addWorkspace: '＋ 워크스페이스 추가 (폴더 열기)',
      toggleRight: '오른쪽 패널 접기/펼치기',
      fork: '현재 세션 포크',
    }

    /** Diagnostic identity: one per loaded module instance, so HMR leftovers are visible. */
    const INSTANCE = Math.random().toString(36).slice(2, 6)
    const stat = { mount: 0, open: 0, close: 0, esc: 0, escClosed: 0, keyup: 0 }
    const keyTrace = []
    const registry = (globalThis.__dshPaletteInstances ??= [])
    registry.push({ id: INSTANCE, stat, live: true })

    /** Record one key event for the on-screen trace (last three are shown). */
    function noteKey(type, event) {
      if (!store.get().open) return
      keyTrace.push(`${type}:${event.key || '?'}/${event.code || '?'}${event.isComposing ? '·comp' : ''}`)
      if (keyTrace.length > 3) keyTrace.shift()
    }

    /** One-line trace for the footer and the console. */
    function trace(label) {
      const text = `${INSTANCE} m${stat.mount} o${stat.open} c${stat.close} e${stat.esc}`
      console.log(`[palette ${label}] ${text} open=${store.get().open}`)
    }

    /** Modal-ish nodes owned by DSH: the palette never steals keys from them. */
    const MODAL_SELECTOR = '[role="dialog"],[aria-modal="true"]'

    /** Recently chosen row ids, most recent first; survives reloads on this origin. */
    const RECENT_KEY = 'dsh.command-palette.recent'
    const RECENT_LIMIT = 24

    /** Read the saved recency list, tolerating absent or broken storage. */
    function loadRecent() {
      try {
        const raw = localStorage.getItem(RECENT_KEY)
        if (raw === null) return []
        const parsed = JSON.parse(raw)
        return Array.isArray(parsed) ? parsed.filter(value => typeof value === 'string').slice(0, RECENT_LIMIT) : []
      } catch (_error) {
        return []
      }
    }

    let recentIds = loadRecent()

    /** Front the chosen row and persist the new order. */
    function rememberRecent(id) {
      if (typeof id !== 'string' || id === '') return
      recentIds = [id, ...recentIds.filter(value => value !== id)].slice(0, RECENT_LIMIT)
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(recentIds)) } catch (_error) { /* private mode */ }
    }

    /** Chosen rows first (most recent first), then everything else in build order. */
    function prioritize(rows) {
      if (recentIds.length === 0) return rows
      const order = new Map(recentIds.map((id, index) => [id, index]))
      const chosen = rows.filter(row => order.has(row.id)).sort((left, right) => order.get(left.id) - order.get(right.id))
      const rest = rows.filter(row => !order.has(row.id))
      return [...chosen, ...rest]
    }

    // ------------------------------------------------------------------ state

    /** @type {{open: boolean, query: string, index: number, rows: readonly any[]}} */
    let state = { open: false, query: '', index: 0, rows: [] }
    const listeners = new Set()
    let allRows = []
    let restoreFocus = null

    const emit = () => { for (const listener of [...listeners]) listener() }

    const store = {
      get: () => state,
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      set(patch) {
        state = { ...state, ...patch }
        emit()
      },
      open(build) {
        if (state.open) return
        restoreFocus = document.activeElement
        allRows = build()
        state = { open: true, query: '', index: 0, rows: allRows }
        stat.open += 1
        emit()
        trace('open')
      },
      close() {
        if (!state.open) return
        state = { open: false, query: '', index: 0, rows: state.rows }
        stat.close += 1
        emit()
        trace('close')
        const target = restoreFocus
        restoreFocus = null
        if (target && typeof target.focus === 'function') {
          try { target.focus() } catch (_error) { /* the element may be gone */ }
        }
      },
      setQuery(query) {
        const rows = filterRows(allRows, query)
        store.set({ query, rows, index: 0 })
      },
      move(delta) {
        if (state.rows.length === 0) return
        const next = (state.index + delta + state.rows.length) % state.rows.length
        store.set({ index: next })
      },
      setIndex(index) {
        if (index !== state.index) store.set({ index })
      },
      runActive() {
        const row = state.rows[state.index]
        if (row === undefined) return
        rememberRecent(row.id)
        store.close()
        try { row.run() } catch (error) { console.error('command-palette: action failed', error) }
      },
      run(row) {
        rememberRecent(row.id)
        store.close()
        try { row.run() } catch (error) { console.error('command-palette: action failed', error) }
      },
    }

    // ------------------------------------------------------------------ rows

    /** Run a reader, returning `fallback` instead of throwing. */
    function safe(read, fallback) {
      try {
        const value = read()
        return value === undefined ? fallback : value
      } catch (_error) {
        return fallback
      }
    }

    /** Short relative time for a completion or activity stamp. */
    function ago(stamp) {
      const value = typeof stamp === 'number' ? stamp : Number(stamp)
      if (!Number.isFinite(value) || value <= 0) return ''
      const minutes = Math.round((Date.now() - value) / 60000)
      if (minutes < 1) return '방금'
      if (minutes < 60) return `${minutes}분 전`
      const hours = Math.round(minutes / 60)
      if (hours < 24) return `${hours}시간 전`
      const days = Math.round(hours / 24)
      if (days < 8) return `${days}일 전`
      const date = new Date(value)
      return `${date.getMonth() + 1}/${date.getDate()}`
    }

    /** Last path segment of a workspace directory. */
    function basePath(path) {
      if (typeof path !== 'string' || path === '') return ''
      const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/)
      return parts[parts.length - 1] || path
    }

    /** The Session the main view retains, or null when none is selected. */
    function currentSessionId(ctx) {
      const list = safe(() => ctx.sessions.list.getSnapshot(), null)
      if (list === null || list.byId === undefined) return null
      for (const id of Object.keys(list.byId)) {
        const row = list.byId[id]
        if (row === null || row === undefined) continue
        if (row.retainedBy !== undefined && (row.retainedBy.mainView || 0) > 0) return id
      }
      return null
    }

    /** Working directory of the selected Session, for skipping its own Workspace. */
    function currentSessionPath(ctx) {
      const list = safe(() => ctx.sessions.list.getSnapshot(), null)
      if (list === null || list.byId === undefined) return ''
      const id = currentSessionId(ctx)
      if (id === null) return ''
      const row = list.byId[id]
      return row !== null && row !== undefined && typeof row.cwd === 'string' ? row.cwd : ''
    }

    /**
     * Invoke one registered application command, exactly as a native menu row
     * does: the registry resolves it against the page context and runs it.
     * The registry is not exported on the service type, so a missing member
     * simply leaves the commands group out.
     */
    function invokeCommand(ctx, id) {
      const registry = safe(() => ctx.shortcuts.registry, null)
      if (registry === null || typeof registry.invoke !== 'function') return
      const active = typeof document !== 'undefined' ? document.activeElement : null
      registry.invoke(id, {
        region: 'page',
        modal: null,
        target: active instanceof Element ? active : null,
      })
    }

    /**
     * Pick a directory through the product's own picker, register it as a
     * Workspace, then connect it. The browse dialog renders inside a
     * `directoryFlow` hole, so an empty hole (collapsed sidebar, no hero page)
     * means the pick would never resolve — refuse instead of hanging.
     */
    async function addWorkspace(ctx) {
      const holes = ['sidebar.workspaces.directoryFlow', 'conversation.hero.workspace.directoryFlow',
        'workspace.picker.directoryFlow']
      const mounted = holes.some(key => safe(() => ctx.slots.entries(key).length, 0) > 0)
      if (!mounted) {
        console.warn('command-palette: directory dialog is not mounted; open the sidebar and retry')
        return
      }
      const path = await ctx.uiWorkspace.pickDirectory()
      if (path === null || path === undefined || path === '') return
      const workspace = await ctx.workspaces.create({ path })
      await ctx.uiWorkspace.openWorkspace(workspace.workspaceId)
    }

    /**
     * Build every row for one opening.
     * @param {any} ctx - client plugin context.
     * @returns {readonly any[]} rows in display order.
     */
    function buildRows(ctx) {
      const rows = []
      const catalog = safe(() => ctx.shortcuts.catalog.getSnapshot(), [])
      const available = new Set((Array.isArray(catalog) ? catalog : []).map(entry => String(entry.id)))
      const list = safe(() => ctx.sessions.list.getSnapshot(), null)
      const statusMap = safe(() => ctx.uiSession.sessionStatus.getSnapshot(), null)
      if (list !== null && list.byId !== undefined) {
        const archived = new Set(safe(() => ctx.workspaces.list.getSnapshot().archivedSessionIds, []) || [])
        const ids = Array.isArray(list.ids) ? list.ids : Object.keys(list.byId)
        const unseen = []
        const seen = []
        const running = []
        for (const id of ids) {
          const row = list.byId[id]
          if (row === undefined || row === null) continue
          if (archived.has(id) || row.blank === true || row.origin === 'subagent') continue
          const status = statusMap !== null ? statusMap.get(id) : undefined
          const unread = status !== undefined && status.completionUnread === true
          const entry = {
            id: `session:${id}`,
            title: row.displayTitle || row.title || String(id),
            detail: [row.cwd === undefined ? '' : basePath(row.cwd), ago(row.updatedAt)].filter(Boolean).join(' · '),
            trailing: (row.retainedBy !== undefined && (row.retainedBy.mainView || 0) > 0) ? STR.current : '',
            stamp: Number(row.updatedAt) || 0,
            run: () => { ctx.uiWorkspace.openSession(id) },
          }
          if (unread) {
            // Finished while the user was elsewhere: the one thing they owe a look.
            unseen.push({ ...entry, status: 'done', group: STR.done, tier: 'unseen' })
          } else if (row.running === true) {
            running.push({ ...entry, status: 'ongoing', group: STR.running, tier: 'running' })
          } else {
            // Already seen (or never ran): no dot, like the sidebar.
            seen.push({ ...entry, status: undefined, group: STR.done, tier: 'seen' })
          }
        }
        unseen.sort((left, right) => left.stamp - right.stamp)
        seen.sort((left, right) => left.stamp - right.stamp)
        running.sort((left, right) => right.stamp - left.stamp)
        for (const row of unseen) rows.push(row)
        for (const row of seen) rows.push(row)
        for (const row of running) rows.push(row)
      }

      const workspaceList = safe(() => ctx.workspaces.list.getSnapshot(), null)
      const items = workspaceList !== null && Array.isArray(workspaceList.items) ? workspaceList.items : []
      if (!available.has('workspace.add')) {
        rows.push({
          id: 'workspace:add',
          group: STR.workspaces,
          title: STR.addWorkspace,
          detail: '',
          run: () => { void addWorkspace(ctx) },
        })
      }
      const currentPath = currentSessionPath(ctx)
      for (const workspace of items) {
        if (workspace === null || workspace === undefined || workspace.workspaceId === undefined) continue
        const path = typeof workspace.path === 'string' ? workspace.path : ''
        // The Workspace holding the current Session is where the user already is.
        if (path !== '' && currentPath !== '' && (currentPath === path || currentPath.startsWith(`${path}/`))) continue
        const memberIds = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []
        const memberRows = memberIds
          .map(memberId => (list !== null && list.byId !== undefined ? list.byId[memberId] : undefined))
          .filter(member => member !== null && member !== undefined)
        const unreadMember = memberIds.some((memberId) => {
          const status = statusMap !== null ? statusMap.get(memberId) : undefined
          return status !== undefined && status.completionUnread === true
        })
        const busy = memberRows.some(member => member.running === true)
        rows.push({
          id: `workspace:${String(workspace.workspaceId)}`,
          group: STR.workspaces,
          title: workspace.title || basePath(path) || String(workspace.workspaceId),
          status: unreadMember ? 'done' : busy ? 'ongoing' : undefined,
          detail: path === '' ? '' : (path.replace(/[\\/][^\\/]+[\\/]?$/, '') || path),
          run: () => {
            ctx.uiWorkspace.openWorkspace(workspace.workspaceId).catch((error) => {
              console.warn('command-palette: workspace open failed', error)
            })
          },
        })
      }

      const panelLabels = new Map()
      for (const entry of safe(() => ctx.slots.entries('sidebar.panellist'), [])) {
        const options = entry === null || entry === undefined ? undefined : entry.options
        if (options === undefined || options === null || options.id === undefined) continue
        const label = typeof options.label === 'function' ? safe(options.label, String(options.id)) : options.label
        panelLabels.set(String(options.id), String(label === undefined || label === null ? options.id : label))
      }
      for (const entry of safe(() => ctx.slots.entries('main'), [])) {
        const options = entry === null || entry === undefined ? undefined : entry.options
        if (options === undefined || options === null || options.key === undefined) continue
        const key = options.key
        rows.push({
          id: `panel:${String(key)}`,
          group: STR.pages,
          title: panelLabels.get(String(key)) || (key === 'conversation' ? STR.conversation : String(key)),
          detail: '',
          run: () => { ctx.layout.selectPanel(key === 'conversation' ? null : key) },
        })
      }
      for (const entry of safe(() => ctx.sidebarRightTabs.guide(), [])) {
        if (entry === null || entry === undefined || entry.kind === undefined) continue
        const title = typeof entry.title === 'function' ? safe(entry.title, entry.kind) : entry.kind
        rows.push({
          id: `tab:${String(entry.providerId)}:${String(entry.id)}`,
          group: STR.pages,
          title: String(title),
          detail: STR.rightPane,
          run: () => { ctx.sidebarRight.openTab(entry.kind) },
        })
      }

      // Every mounted application command, invoked the same way a native menu
      // row is. Commands carry their own localized label, guards, and dialogs,
      // so the palette stays in step with the product.
      const registry = safe(() => ctx.shortcuts.registry, null)
      if (registry !== null && typeof registry.invoke === 'function' && Array.isArray(catalog)) {
        for (const entry of catalog) {
          if (entry === null || entry === undefined || entry.id === undefined) continue
          if (entry.issue !== null && entry.issue !== undefined) continue
          if (Array.isArray(entry.conflicts) && entry.conflicts.length > 0) continue
          rows.push({
            id: `command:${String(entry.id)}`,
            group: STR.commands,
            title: typeof entry.label === 'string' ? entry.label : String(entry.id),
            detail: Array.isArray(entry.keys) ? entry.keys.join(' ') : '',
            run: () => { invokeCommand(ctx, entry.id) },
          })
        }
      }

      // Fallbacks for the few actions this plugin owns when a command is absent.
      if (!available.has('session.new')) {
        rows.push({
          id: 'action:new-session',
          group: STR.actions,
          title: STR.newSession,
          detail: '',
          run: () => { ctx.uiWorkspace.startSession() },
        })
      }
      rows.push({
        id: 'action:toggle-right',
        group: STR.actions,
        title: STR.toggleRight,
        detail: '',
        run: () => { ctx.sidebarRight.toggleExpanded() },
      })
      if (!available.has('sidebar.left.toggle')) {
        rows.push({
          id: 'action:toggle-sidebar',
          group: STR.actions,
          title: STR.toggleSidebar,
          detail: '',
          run: () => { ctx.layout.toggleSidebar() },
        })
      }
      const current = currentSessionId(ctx)
      if (!available.has('session.fork') && current !== null) {
        rows.push({
          id: 'action:fork',
          group: STR.actions,
          title: STR.fork,
          detail: '',
          run: () => {
            ctx.uiWorkspace.forkSession(current).catch((error) => {
              console.warn('command-palette: fork failed', error)
            })
          },
        })
      }
      // Unseen completions lead: those are the agents that finished while the
      // user was looking elsewhere. Seen completions follow, then recent picks.
      const unseen = rows.filter(row => row.tier === 'unseen')
      const seen = rows.filter(row => row.tier === 'seen')
      const rest = rows.filter(row => row.tier !== 'unseen' && row.tier !== 'seen')
      return [...unseen, ...seen, ...prioritize(rest)]
    }

    /** Every whitespace-separated term must appear in title, detail, or group. */
    function filterRows(rows, query) {
      const terms = String(query).trim().toLowerCase().split(/\s+/).filter(Boolean)
      if (terms.length === 0) return rows
      return rows.filter((row) => {
        const haystack = `${row.title} ${row.detail || ''} ${row.group}`.toLowerCase()
        return terms.every(term => haystack.includes(term))
      })
    }

    // ------------------------------------------------------------------ styles

    const overlayStyle = {
      position: 'fixed',
      inset: 0,
      zIndex: 4000,
      display: 'flex',
      alignItems: 'flex-start',
      justifyContent: 'center',
      paddingTop: '12vh',
      background: 'var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.3))',
      pointerEvents: 'auto',
      fontFamily: 'var(--dsw-font-family, system-ui, sans-serif)',
    }
    const panelStyle = {
      width: 'min(680px, calc(100vw - 32px))',
      display: 'flex',
      flexDirection: 'column',
      overflow: 'hidden',
      background: 'var(--dsw-alias-bg-layer-2, #ffffff)',
      color: 'var(--dsw-alias-label-primary, #1b1b1f)',
      border: '1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12))',
      borderRadius: 'var(--dsw-radius-lg, 12px)',
      boxShadow: 'var(--dsw-shadow-lv3, 0 16px 40px rgba(0, 0, 0, 0.28))',
    }
    const inputStyle = {
      width: '100%',
      boxSizing: 'border-box',
      padding: '14px 16px',
      border: 'none',
      borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08))',
      outline: 'none',
      background: 'transparent',
      color: 'inherit',
      fontSize: '15px',
      fontFamily: 'inherit',
    }
    const listStyle = {
      maxHeight: '54vh',
      overflowY: 'auto',
      padding: '6px',
    }
    const footerStyle = {
      padding: '8px 16px',
      borderTop: '1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08))',
      color: 'var(--dsw-alias-label-tertiary, #8a8a92)',
      fontSize: '11.5px',
    }
    const groupStyle = {
      padding: '8px 10px 4px',
      color: 'var(--dsw-alias-label-tertiary, #8a8a92)',
      fontSize: '11px',
      fontWeight: 600,
      letterSpacing: '0.02em',
    }
    const rowStyle = {
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      width: '100%',
      boxSizing: 'border-box',
      padding: '8px 10px',
      border: 'none',
      textAlign: 'left',
      background: 'transparent',
      color: 'inherit',
      font: 'inherit',
      borderRadius: '8px',
      cursor: 'pointer',
      fontSize: '13.5px',
      lineHeight: '18px',
    }

    const dotBoxStyle = {
      flex: '0 0 auto',
      width: '14px',
      height: '14px',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
    }

    /** Status dot for a row, matching the sidebar's StateDot when it is available. */
    function StatusDot({ status }) {
      const label = status === 'ongoing' ? STR.running : STR.done
      if (typeof StateDot === 'function') {
        return h('span', { style: dotBoxStyle, title: label }, h(StateDot, { state: status }))
      }
      const color = status === 'ongoing'
        ? 'var(--dsw-alias-state-business-primary, #3b82f6)'
        : 'var(--dsw-alias-state-success-primary, #22c55e)'
      return h('span', { style: dotBoxStyle, title: label },
        h('span', { style: { width: '6px', height: '6px', borderRadius: '50%', background: color } }))
    }

    /** One row of the palette. Pointer-down runs the row, so a click never waits for a second gesture. */
    function PaletteRow({ row, active, index }) {
      return h('button', {
        type: 'button',
        style: active ? { ...rowStyle, background: 'var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.16))' } : rowStyle,
        'data-active': active ? 'true' : 'false',
        onMouseMove: () => { store.setIndex(index) },
        onPointerDown: (event) => { event.preventDefault(); store.run(row) },
        onClick: (event) => { event.preventDefault() },
      },
        row.status === undefined ? h('span', { style: dotBoxStyle }) : h(StatusDot, { status: row.status }),
        h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
          h('span', { style: { color: 'var(--dsw-alias-label-tertiary, #8a8a92)' } }, `${row.group} - `),
          row.title),
        row.trailing
          ? h('span', { style: { flex: '0 0 auto', fontSize: '11px', color: 'var(--dsw-alias-brand-primary, #3b82f6)' } }, row.trailing)
          : null,
        row.detail
          ? h('span', {
              style: {
                flex: '0 0 auto', maxWidth: '45%', overflow: 'hidden', textOverflow: 'ellipsis',
                whiteSpace: 'nowrap', fontSize: '11.5px', color: 'var(--dsw-alias-label-tertiary, #8a8a92)',
              },
            }, row.detail)
          : null,
      )
    }

    /** The overlay entry: nothing while closed, the palette while open. */
    function createPalette() {
      return function Palette() {
        const [, force] = React.useReducer(count => count + 1, 0)
        React.useEffect(() => {
          stat.mount += 1
          return () => { stat.mount -= 1 }
        }, [])
        React.useEffect(() => store.subscribe(force), [])
        const snapshot = store.get()
        const inputRef = React.useRef(null)
        const listRef = React.useRef(null)
        React.useEffect(() => {
          if (!snapshot.open) return
          const input = inputRef.current
          if (input !== null) input.focus()
        }, [snapshot.open])
        React.useEffect(() => {
          if (!snapshot.open) return
          const list = listRef.current
          if (list === null) return
          const active = list.querySelector('[data-active="true"]')
          if (active !== null) active.scrollIntoView({ block: 'nearest' })
        }, [snapshot.open, snapshot.index, snapshot.query])
        if (!snapshot.open) return null
        const children = snapshot.rows.map((row, index) =>
          h(PaletteRow, { key: row.id, row, index, active: index === snapshot.index }))
        if (children.length === 0) {
          children.push(h('div', { key: 'empty', style: { ...groupStyle, padding: '18px 10px', fontWeight: 400 } }, STR.empty))
        }
        return h('div', {
          style: overlayStyle,
          onMouseDown: (event) => { if (event.target === event.currentTarget) store.close() },
        },
          h('div', {
            style: panelStyle,
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': 'command palette',
          },
            h('input', {
              ref: inputRef,
              style: inputStyle,
              value: snapshot.query,
              placeholder: STR.placeholder,
              spellCheck: false,
              autoComplete: 'off',
              onChange: (event) => { store.setQuery(event.target.value) },
            }),
            h('div', { ref: listRef, style: listStyle }, children),
            h('div', { style: footerStyle },
              h('div', { style: { display: 'flex', gap: '12px', justifyContent: 'space-between' } },
                h('span', null, STR.hint.replace('0', String(stat.esc))),
                h('span', { style: { fontFamily: 'monospace' } },
                  `${INSTANCE} o${stat.open} c${stat.close} e${stat.esc}`),
              ),
              h('div', { style: { fontFamily: 'monospace', fontSize: '10.5px', marginTop: '2px', opacity: 0.75 } },
                keyTrace.length === 0 ? 'keys: —' : `keys: ${keyTrace.join('  ')}`),
            ),
          ),
        )
      }
    }

    // ------------------------------------------------------------------ input

    /**
     * Install the capture-phase listener. Opening consumes the chord before the
     * composer or the terminal sees it; while open only navigation keys are
     * intercepted, so typing still reaches the input.
     */
    function installHotkey(ctx) {
      const build = () => buildRows(ctx)
      /** The open chord, also used as the close chord while the palette is up. */
      const isToggleChord = (event) => event.code === 'KeyK'
        && (event.ctrlKey || event.metaKey) && !event.shiftKey && !(event.altKey && !event.ctrlKey)

      const onKeyDown = (event) => {
        noteKey('dn', event)
        const escape = event.key === 'Escape' || event.key === 'Esc' || event.code === 'Escape'
        // Escape closes even mid-composition: pressing it while an IME session
        // is open is exactly how a user gives up on a Korean search query, and
        // some IMEs report that key as `Process` with the physical code intact.
        if (escape) {
          stat.esc += 1
          trace('esc-keydown')
        }
        if (store.get().open && escape) {
          event.preventDefault()
          event.stopPropagation()
          event.stopImmediatePropagation()
          stat.escClosed += 1
          store.close()
          return
        }
        // The chord toggles: an IME that swallows Escape cannot trap the user.
        if (store.get().open && isToggleChord(event)) {
          event.preventDefault()
          event.stopPropagation()
          event.stopImmediatePropagation()
          store.close()
          return
        }
        if (event.isComposing || event.key === 'Process') return
        if (store.get().open) {
          if (event.key === 'ArrowDown') {
            event.preventDefault(); event.stopPropagation(); store.move(1); return
          }
          if (event.key === 'ArrowUp') {
            event.preventDefault(); event.stopPropagation(); store.move(-1); return
          }
          if (event.key === 'Enter') {
            event.preventDefault(); event.stopPropagation(); store.runActive(); return
          }
          return
        }
        // Ctrl+K is Notion's own chord; Ctrl+Alt+K is the fallback when a
        // browser claims the bare chord for its search bar.
        if (event.repeat === true || !isToggleChord(event)) return
        const target = event.target
        if (target instanceof Element) {
          if (target.closest('.xterm') !== null) return
          if (target.closest(MODAL_SELECTOR) !== null) return
        }
        event.preventDefault()
        event.stopPropagation()
        store.open(build)
      }
      // An input method may consume the keydown while cancelling its
      // composition; Escape's keyup still arrives, so close there too.
      const onKeyUp = (event) => {
        if (!store.get().open) return
        noteKey('up', event)
        stat.keyup += 1
        if (event.key !== 'Escape' && event.key !== 'Esc' && event.code !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        store.close()
      }
      window.addEventListener('keydown', onKeyDown, true)
      window.addEventListener('keyup', onKeyUp, true)
      const self = registry.find(entry => entry.id === INSTANCE)
      return () => {
        window.removeEventListener('keydown', onKeyDown, true)
        window.removeEventListener('keyup', onKeyUp, true)
        if (self !== undefined) self.live = false
        store.close()
        trace('dispose')
      }
    }

    return {
      inject: ['slots', 'sessions', 'workspaces', 'uiWorkspace', 'uiSession', 'layout', 'sidebarRight', 'sidebarRightTabs', 'shortcuts'],
      apply(ctx) {
        const Palette = createPalette()
        ctx.effect(() => installHotkey(ctx), 'command-palette: Ctrl+K listener')
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'command-palette',
          order: 200,
        }, Palette))
      },
    }
  },
})

// hmr probe 1797226552561

// hmr round 2 1797227111450

// hmr round 3 1797227115678

// hmr round 4 1797227119903

// hmr round 5 1797227124123

// hmr round 6 1797227128347
