import { afterEach, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import type { Session } from '../types'
import { useSession } from '../hooks/useSession'
import { getSession, loadDocument } from '../lib/session-store'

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
  vi.stubGlobal('window', { location: { pathname }, scrollTo: vi.fn(), addEventListener: vi.fn() })
  vi.stubGlobal('history', { pushState: vi.fn() })
  vi.stubGlobal('requestAnimationFrame', vi.fn())
  const setContent = vi.fn()
  const trigger = vi.fn()
  const { handleSessionSelect, resetToHome } = useSession({
    editor: { commands: { setContent }, getText: () => '' } as unknown as Editor,
    activeSession: null, activeSessionRef: { current: null }, setActiveSession: vi.fn(),
    setMessages: vi.fn(), setTimeline: vi.fn(), setAgentStates: vi.fn(), setSaveStatus: vi.fn(),
    lastDocSnapshot: { current: '' }, lastProcessedMsg: { current: 0 },
    orchestratorRef: { current: { trigger, onMessage: vi.fn(), applyApprovedEdit: vi.fn(), destroy: vi.fn() } },
    messagesRef: { current: [] },
  })
  const select = (id: string) => handleSessionSelect({ id, template: 'blank' } as Session, [])
  return { select, resetToHome, setContent, trigger }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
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
  expect(setContent.mock.calls).toEqual([['B']])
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
  expect(setContent.mock.calls).toEqual([['B']])
})
