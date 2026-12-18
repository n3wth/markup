import { afterEach, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import type { Session } from '../types'
import { useSession } from '../hooks/useSession'
import { useMarkupEditor } from '../hooks/use-markup-editor'
import { getSession, loadDocument, saveDocument, updateSessionTitle } from '../lib/session-store'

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

vi.mock('react', () => ({
  useState: (value: unknown) => [value, vi.fn()],
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => void) => effect(),
}))
vi.mock('../lib/session-store', () => ({
  listSessions: async () => [],
  getSession: vi.fn(),
  loadDocument: vi.fn(),
  saveDocument: vi.fn().mockResolvedValue(undefined),
  updateSessionTitle: vi.fn().mockResolvedValue(undefined),
  publishDocumentEdit: vi.fn(),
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
  vi.stubGlobal('window', { location: { pathname }, scrollTo: vi.fn(), addEventListener: vi.fn(), setTimeout })
  vi.stubGlobal('history', { pushState: vi.fn() })
  vi.stubGlobal('requestAnimationFrame', vi.fn())
  const activeSessionRef = { current: null as Session | null }
  const { editor, lastDocSnapshot, pendingDocuments } = useMarkupEditor({
    isViewMode: false, activeSessionRef, setActiveSession: vi.fn(), setSaveStatus: vi.fn(),
    orchestratorRef: { current: null }, toast: vi.fn(), docSaveDebounceMs: 2000,
    docEditReactDebounceMs: 500, savedStatusFadeMs: 1000,
  })
  const setContent = vi.mocked(editor!.commands.setContent)
  const trigger = vi.fn()
  const { handleSessionSelect, resetToHome } = useSession({
    editor, activeSession: null, activeSessionRef, setActiveSession: vi.fn(),
    setMessages: vi.fn(), setTimeline: vi.fn(), setAgentStates: vi.fn(), setSaveStatus: vi.fn(),
    lastDocSnapshot, pendingDocuments, lastProcessedMsg: { current: 0 },
    orchestratorRef: { current: { trigger, onMessage: vi.fn(), applyApprovedEdit: vi.fn(), destroy: vi.fn() } },
    messagesRef: { current: [] },
  })
  const select = (id: string) => handleSessionSelect({ id, template: 'blank' } as Session, [])
  return { select, resetToHome, setContent, trigger }
}

it('keeps edits and title with A when Back interrupts B and route lookup is slow', async () => {
  const { select, setContent } = useTestSession()
  vi.mocked(loadDocument).mockResolvedValueOnce('A').mockResolvedValueOnce('B')
  await select('a')
  setContent('edited A')
  const loading = select('b')
  vi.mocked(getSession).mockReturnValueOnce(new Promise(() => {}))
  window.location.pathname = '/s/a'
  const [, back] = vi.mocked(window.addEventListener).mock.calls.find(([name]) => name === 'popstate')!
  if (typeof back !== 'function') throw new Error('Missing popstate handler')
  back(new Event('popstate'))
  await loading
  await vi.advanceTimersByTimeAsync(2100)
  expect(vi.mocked(saveDocument).mock.calls).toEqual([['a', 'edited A']])
  expect(vi.mocked(updateSessionTitle).mock.calls).toEqual([['a', 'edited A']])
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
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
