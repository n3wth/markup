import { afterEach, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import type { Session } from '../types'
import { useSession } from '../hooks/useSession'
import { useMarkupEditor } from '../hooks/use-markup-editor'
import { getSession, listSessions, loadDocument, saveDocument, updateSessionTitle } from '../lib/session-store'

vi.mock('@tiptap/react', () => ({
  useEditor: ({ onUpdate }: { onUpdate: (event: { editor: Editor }) => void }) => {
    let html = ''
    const editor = {
      commands: {
        setContent: vi.fn((value: string, options?: { emitUpdate?: boolean }) => {
          html = value
          if (options?.emitUpdate !== false) onUpdate({ editor: editor as unknown as Editor })
        }),
      },
      getHTML: () => html,
      getText: () => html,
      get state() {
        const text = html
        return { doc: { toJSON: () => ({ content: [{ type: 'heading', attrs: { level: 1 }, content: [{ text }] }] }) } }
      },
    }
    return editor
  },
}))
vi.mock('../agent-cursor', () => ({ AgentCursors: {} }))
vi.mock('../doc-minimap', () => ({ DocMinimap: { configure: vi.fn() } }))

const cleanups = vi.hoisted(() => new Set<() => void>())

vi.mock('react', () => ({
  useState: (value: unknown) => [value, vi.fn()],
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => void | (() => void)) => {
    const cleanup = effect()
    if (cleanup) cleanups.add(cleanup)
  },
}))
vi.mock('../lib/session-store', () => ({
  listSessions: vi.fn().mockResolvedValue([]),
  getSession: vi.fn(),
  loadDocument: vi.fn(),
  saveDocument: vi.fn().mockResolvedValue(undefined),
  updateSessionTitle: vi.fn().mockResolvedValue(undefined),
  publishDocumentEdit: vi.fn(),
  closeDocumentBroadcast: vi.fn(),
  loadChatMessages: async () => [],
  loadAgentTasks: async () => [],
  loadAgentPersonas: async () => [],
  saveAgentPersonas: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../lib/supabase', () => ({ supabase: {} }))
vi.mock('../lib/analytics', () => ({ events: { sessionOpened: vi.fn() } }))
vi.mock('../agent', () => ({ DEFAULT_PERSONAS: { Aiden: 'Engineer', Nova: 'Product' } }))
vi.mock('../lib/agent-personas', () => ({ agentConfigsToPersonas: vi.fn() }))
vi.mock('../lib/agent-presets', () => ({ AGENT_PRESETS: [] }))

function useTestSession(pathname = '/') {
  vi.useFakeTimers()
  vi.stubGlobal('document', { title: '' })
  const events = new EventTarget()
  vi.stubGlobal('window', Object.assign(events, { location: { pathname }, scrollTo: vi.fn(), setTimeout }))
  vi.stubGlobal('history', { pushState: vi.fn() })
  vi.stubGlobal('requestAnimationFrame', vi.fn())
  const activeSessionRef = { current: null as Session | null }
  const { editor, lastDocSnapshot, pendingDocuments } = useMarkupEditor({
    isViewMode: false, activeSessionRef, onTitleChange: (id, title) => renameSession(id, title), setSaveStatus: vi.fn(),
    orchestratorRef: { current: null }, toast: vi.fn(), docSaveDebounceMs: 2000,
    docEditReactDebounceMs: 500, savedStatusFadeMs: 1000,
  })
  const setContent = vi.mocked(editor!.commands.setContent)
  const trigger = vi.fn()
  const { handleSessionSelect, resetToHome, setSessions, renameSession } = useSession({
    editor, activeSession: null, activeSessionRef, setActiveSession: vi.fn(),
    setMessages: vi.fn(), setTimeline: vi.fn(), setAgentStates: vi.fn(), setSaveStatus: vi.fn(),
    lastDocSnapshot, pendingDocuments, lastProcessedMsg: { current: 0 },
    orchestratorRef: { current: { trigger, onMessage: vi.fn(), applyApprovedEdit: vi.fn(), destroy: vi.fn() } },
    messagesRef: { current: [] },
  })
  const select = (id: string) => handleSessionSelect({ id, template: 'blank' } as Session, [])
  return { select, resetToHome, setContent, trigger, setSessions, activeSessionRef, handleSessionSelect }
}

function unmount() {
  cleanups.forEach(cleanup => cleanup())
  cleanups.clear()
}

it('keeps edits and title with A when Back interrupts B and route lookup is slow', async () => {
  const { select, setContent } = useTestSession()
  vi.mocked(loadDocument).mockResolvedValueOnce('A').mockResolvedValueOnce('B')
  await select('a')
  setContent('edited A')
  const loading = select('b')
  vi.mocked(getSession).mockReturnValueOnce(new Promise(() => {}))
  window.location.pathname = '/s/a'
  window.dispatchEvent(new Event('popstate'))
  await loading
  await vi.advanceTimersByTimeAsync(2100)
  expect(vi.mocked(saveDocument).mock.calls).toEqual([['a', 'edited A']])
  expect(vi.mocked(updateSessionTitle).mock.calls).toEqual([['a', 'edited A']])
})

afterEach(() => {
  unmount()
  vi.mocked(loadDocument).mockReset()
  vi.mocked(getSession).mockReset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it.each(['unmount', 'popstate'])('ignores an outstanding load after %s', async reason => {
  const { select, setContent, trigger } = useTestSession()
  let resolve!: (html: string) => void
  vi.mocked(loadDocument).mockReturnValueOnce(new Promise(done => { resolve = done }))
  const loading = select('a')
  if (reason === 'unmount') unmount()
  else window.dispatchEvent(new Event('popstate'))
  resolve('A')
  await loading
  vi.runAllTimers()
  expect(setContent).not.toHaveBeenCalled()
  expect(trigger).not.toHaveBeenCalled()
})

it('updates the sidebar title after a background save without resaving on reopen', async () => {
  const { select, setContent, setSessions, activeSessionRef, handleSessionSelect } = useTestSession()
  vi.mocked(loadDocument).mockResolvedValueOnce('A').mockResolvedValueOnce('B').mockResolvedValueOnce('new A')
  await select('a')
  setContent('new A')
  await select('b')
  await vi.advanceTimersByTimeAsync(2100)
  expect(activeSessionRef.current?.id).toBe('b')
  const update = vi.mocked(setSessions).mock.lastCall?.[0]
  if (typeof update !== 'function') throw new Error('Missing sidebar title update')
  const sidebar = update([{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] as Session[])
  expect(sidebar.map(s => s.title)).toEqual(['new A', 'B'])
  await handleSessionSelect(sidebar[0], [])
  await vi.advanceTimersByTimeAsync(2100)
  expect(activeSessionRef.current?.title).toBe('new A')
  expect(saveDocument).toHaveBeenCalledTimes(1)
})

it('preserves an edited title when a stale session list arrives during navigation', async () => {
  const { select, setContent, setSessions, activeSessionRef } = useTestSession()
  vi.mocked(loadDocument).mockResolvedValueOnce('A').mockResolvedValueOnce('B').mockResolvedValueOnce('new A')
  await select('a')
  setContent('new A')
  let finish!: (rows: Session[]) => void
  vi.mocked(listSessions).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await select('b')
  await vi.advanceTimersByTimeAsync(2100)
  finish([{ id: 'a', title: 'A' } as Session])
  await Promise.resolve()
  expect(setSessions).toHaveBeenLastCalledWith([{ id: 'a', title: 'new A' }])
  await select('a')
  expect(activeSessionRef.current?.title).toBe('new A')
})

it('ignores an older list after a newer list confirms a rename', async () => {
  const { select, setContent, setSessions } = useTestSession()
  vi.mocked(loadDocument).mockResolvedValueOnce('A').mockResolvedValueOnce('B').mockResolvedValueOnce('C')
  await select('a')
  setContent('new A')
  let finish!: (rows: Session[]) => void
  vi.mocked(listSessions).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await select('b')
  await vi.advanceTimersByTimeAsync(2100)
  vi.mocked(listSessions).mockResolvedValueOnce([{ id: 'a', title: 'new A' } as Session])
  await select('c')
  finish([{ id: 'a', title: 'A' } as Session])
  await Promise.resolve()
  expect(setSessions).toHaveBeenLastCalledWith([{ id: 'a', title: 'new A' }])
})

it('accepts a rename from another tab on a refresh started after the write', async () => {
  const { select, setContent, setSessions, handleSessionSelect, activeSessionRef } = useTestSession()
  vi.mocked(loadDocument).mockResolvedValueOnce('A').mockResolvedValueOnce('B').mockResolvedValueOnce('new A')
  await select('a')
  setContent('new A')
  await vi.advanceTimersByTimeAsync(2100)
  const remote = { id: 'a', title: 'other tab' } as Session
  vi.mocked(listSessions).mockResolvedValueOnce([remote])
  await select('b')
  expect(setSessions).toHaveBeenLastCalledWith([remote])
  await handleSessionSelect(remote, [])
  expect(activeSessionRef.current?.title).toBe('other tab')
})

it('debounces per document and restores pending edits on a quick return', async () => {
  const { select, setContent } = useTestSession()
  vi.mocked(loadDocument).mockResolvedValueOnce('A').mockResolvedValueOnce('B')
  await select('a')
  setContent('first edit')
  setContent('edited A')
  await select('b')
  setContent('edited B')
  await select('a')
  expect(setContent).toHaveBeenLastCalledWith('edited A', { emitUpdate: false })
  await vi.advanceTimersByTimeAsync(2100)
  expect(vi.mocked(saveDocument).mock.calls).toEqual([['a', 'edited A'], ['b', 'edited B']])
  expect(vi.mocked(updateSessionTitle).mock.calls).toEqual([['a', 'edited A'], ['b', 'edited B']])
})

it('serializes a new edit after returning during an in-flight save', async () => {
  const { select, setContent } = useTestSession()
  let finish!: () => void
  vi.mocked(saveDocument).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  vi.mocked(loadDocument).mockResolvedValueOnce('A').mockResolvedValueOnce('B')
  await select('a')
  setContent('first edit')
  await vi.advanceTimersByTimeAsync(2000)
  await select('b')
  await select('a')
  expect(setContent).toHaveBeenLastCalledWith('first edit', { emitUpdate: false })
  setContent('new edit')
  await vi.advanceTimersByTimeAsync(2000)
  expect(saveDocument).toHaveBeenCalledTimes(1)
  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(vi.mocked(saveDocument).mock.calls).toEqual([['a', 'first edit'], ['a', 'new edit']])
})

it('ignores a late document response after another session opens', async () => {
  const { select, setContent, trigger } = useTestSession()
  let finish!: (html: string) => void
  vi.mocked(loadDocument)
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce('B')
  const first = select('a')
  await select('b')
  finish('A')
  await first
  vi.runAllTimers()
  expect(setContent.mock.calls).toEqual([['B', { emitUpdate: false }]])
  expect(trigger.mock.calls).toEqual([['doc-opened']])
})

it('skips the delayed agent trigger after returning home', async () => {
  const { select, resetToHome, trigger } = useTestSession()
  vi.mocked(loadDocument).mockResolvedValueOnce('A')
  await select('a')
  resetToHome()
  vi.runAllTimers()
  expect(trigger).not.toHaveBeenCalled()
})

it('ignores an initial URL lookup superseded by a direct selection', async () => {
  vi.mocked(getSession).mockResolvedValueOnce({ id: 'a' } as Session)
  vi.mocked(loadDocument).mockResolvedValueOnce('B')
  const { select, setContent } = useTestSession('/s/a')
  await select('b')
  expect(vi.mocked(loadDocument).mock.calls).toEqual([['b']])
  expect(setContent.mock.calls).toEqual([['B', { emitUpdate: false }]])
})
