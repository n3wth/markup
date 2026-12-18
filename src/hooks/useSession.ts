import { useState, useCallback, useEffect, useRef } from 'react'
import { listSessions, getSession, createSession, loadDocument, loadChatMessages, loadAgentPersonas, saveAgentPersonas, saveDocument, loadAgentTasks, updateSessionTitle } from '../lib/session-store'
import { DOC_TEMPLATES } from '../templates'
import { supabase } from '../lib/supabase'
import { DEFAULT_PERSONAS } from '../agent'
import { agentConfigsToPersonas } from '../lib/agent-personas'
import { AGENT_PRESETS } from '../lib/agent-presets'
import { events } from '../lib/analytics'
import type { Session, AgentConfig, Message, AgentState, AgentTask } from '../types'
import type { Editor } from '@tiptap/react'
import type { GoogleDocFile } from '../TemplatePickerModal'

const DEFAULT_AGENT_CONFIGS: AgentConfig[] = [
  { name: 'Aiden', persona: DEFAULT_PERSONAS.Aiden, owner: 'You', color: '#30d158' },
  { name: 'Nova', persona: DEFAULT_PERSONAS.Nova, owner: 'Sarah', color: '#ff6961' },
]

export { DEFAULT_AGENT_CONFIGS }

function now() {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}
function uid() {
  return Math.random().toString(36).slice(2, 9)
}

export { now, uid }

interface UseSessionOptions {
  editor: Editor | null
  /** Current session state, owned by `useSessionState`. */
  activeSession: Session | null
  /** Setter for the active session, owned by `useSessionState`. */
  setActiveSession: React.Dispatch<React.SetStateAction<Session | null>>
  /** Mirror ref of the active session, owned by `useSessionState`. */
  activeSessionRef: React.MutableRefObject<Session | null>
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>
  setTimeline: React.Dispatch<React.SetStateAction<import('../types').TimelineEntry[]>>
  setAgentStates: React.Dispatch<React.SetStateAction<Record<string, AgentState>>>
  setSaveStatus: React.Dispatch<React.SetStateAction<'saved' | 'saving' | 'idle'>>
  lastDocSnapshot: React.MutableRefObject<string>
  pendingDocuments: React.RefObject<ReadonlyMap<string, { html: string }>>
  lastProcessedMsg: React.MutableRefObject<number>
  orchestratorRef: React.RefObject<ReturnType<typeof import('../orchestrator').createOrchestrator> | null>
  messagesRef: React.RefObject<Message[]>
  setTasks?: React.Dispatch<React.SetStateAction<AgentTask[]>>
  /**
   * When true, skip the initial \`setContent(savedDoc)\` during session
   * hydration. Used by spectator clients: if a Realtime update has
   * already populated the editor with a newer snapshot than
   * \`loadDocument\` returns, we must not overwrite it.
   */
  suppressDocHydrateRef?: React.RefObject<boolean>
}

export function useSession({
  editor,
  activeSession,
  setActiveSession,
  activeSessionRef,
  setMessages,
  setTimeline,
  setAgentStates,
  setSaveStatus,
  lastDocSnapshot: lastDocSnapshotRef,
  pendingDocuments,
  lastProcessedMsg: lastProcessedMsgRef,
  orchestratorRef,
  messagesRef,
  setTasks,
  suppressDocHydrateRef,
}: UseSessionOptions) {
  const [sessions, setSessions] = useState<Session[]>([])
  const [sessionsLoaded, setSessionsLoaded] = useState(false)
  const [activeAgents, setActiveAgents] = useState<AgentConfig[]>(DEFAULT_AGENT_CONFIGS)
  // Even reopening the same session must invalidate its previous load.
  const navigation = useRef(0)
  const listRequest = useRef(0)
  const pendingTitles = useRef(new Map<string, { title: string, protectThrough: number }>())

  const renameSession = useCallback((id: string, title: string) => {
    const edit = { title, protectThrough: Infinity }
    pendingTitles.current.set(id, edit)
    setSessions(rows => rows.map(row => row.id === id ? { ...row, title } : row))
    setActiveSession(current => current?.id === id ? { ...current, title } : current)
    updateSessionTitle(id, title).then(() => {
      // Only requests already in flight can predate this write.
      edit.protectThrough = listRequest.current
    }).catch(err => {
      if (pendingTitles.current.get(id) === edit) pendingTitles.current.delete(id)
      console.error('[App] updateSessionTitle error:', err)
    })
  }, [setActiveSession])

  // An earlier list request can still return the old title after an edit.
  const applySessions = useCallback((rows: Session[]) => {
    setSessions(rows.map(row => {
      const edit = pendingTitles.current.get(row.id)
      if (!edit) return row
      if (listRequest.current <= edit.protectThrough) return { ...row, title: edit.title }
      pendingTitles.current.delete(row.id)
      return row
    }))
  }, [])

  // A newer list can confirm a rename and clear its pending title first.
  const refreshSessions = useCallback(() => {
    const request = ++listRequest.current
    listSessions().then(rows => {
      if (request === listRequest.current) applySessions(rows)
    }).catch(console.error).finally(() => {
      if (request === listRequest.current) setSessionsLoaded(true)
    })
  }, [applySessions])

  useEffect(() => {
    const invalidate = () => ++listRequest.current
    refreshSessions()
    return () => { invalidate() }
  }, [refreshSessions])

  const navigateToSession = useCallback((session: Session) => {
    history.pushState({ sessionId: session.id }, '', `/s/${session.id}`)
    window.scrollTo(0, 0)
  }, [])

  const handleSessionSelect = async (session: Session, agents: AgentConfig[]) => {
    const request = ++navigation.current
    if (window.location.pathname !== `/s/${session.id}`) navigateToSession(session)

    // Spectators subscribe immediately. Authors keep the old editor paired
    // with its owner until the replacement document is ready to install.
    if (suppressDocHydrateRef) {
      suppressDocHydrateRef.current = false
      setActiveSession(session)
      activeSessionRef.current = session
    } else if (activeSessionRef.current?.id === session.id) {
      return
    }

    const [savedDoc, savedMessages, savedPersonas, savedTasks] = await Promise.all([
      pendingDocuments.current.get(session.id)?.html ?? loadDocument(session.id).catch(() => null),
      loadChatMessages(session.id).catch(() => []),
      loadAgentPersonas(session.id).catch(() => []),
      loadAgentTasks(session.id).catch(() => []),
    ])
    if (request !== navigation.current) return

    const title = pendingTitles.current.get(session.id)?.title
    if (title !== undefined) session = { ...session, title }

    // Reset all session-specific state
    setMessages([])
    setTimeline([])
    setAgentStates({})
    setSaveStatus('idle')
    lastProcessedMsgRef.current = 0
    setTasks?.([])  // Reset tasks on session switch

    setActiveSession(session)
    activeSessionRef.current = session
    events.sessionOpened(session.id, session.template)

    // Restore tasks
    if (savedTasks.length > 0) {
      setTasks?.(savedTasks)
    }

    // Restore agent personas if saved, otherwise use provided or current agents
    let currentAgents: AgentConfig[]
    if (savedPersonas.length > 0) {
      const restored = savedPersonas.map(p => ({
        name: p.name,
        persona: p.system_prompt,
        owner: p.owner,
        color: p.color,
        // Rhythm is preset-driven, not persisted in DB. Look up by name so
        // restored sessions still get the agent's signature typing rhythm.
        rhythm: AGENT_PRESETS.find(pr => pr.name === p.name)?.rhythm,
      }))
      setActiveAgents(restored)
      currentAgents = restored
    } else {
      currentAgents = agents.length > 0 ? agents : DEFAULT_AGENT_CONFIGS
      setActiveAgents(currentAgents)
      saveAgentPersonas(session.id, agentConfigsToPersonas(currentAgents))
        .catch(err => console.error('[App] saveAgentPersonas error:', err))
    }

    // In spectator mode, a Realtime update may race ahead of loadDocument
    // and put newer content in the editor. Skip hydration in that case so
    // we don't overwrite the fresher snapshot.
    if (suppressDocHydrateRef?.current) {
      // no-op: keep whatever Realtime just applied
    } else if (savedDoc && editor) {
      editor.commands.setContent(savedDoc, { emitUpdate: false })
    } else {
      const template = DOC_TEMPLATES[session.template]
      if (template && editor) {
        editor.commands.setContent(template.content)
      } else if (editor) {
        editor.commands.setContent('<h1>Untitled</h1><p></p>')
      }
    }

    // Restore messages regardless of doc state
    if (savedMessages.length > 0) {
      const restored: Message[] = savedMessages.map(m => ({
        id: m.id, from: m.sender, text: m.text, time: new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), reasoning: m.reasoning || undefined,
      }))
      setMessages(restored)
      lastProcessedMsgRef.current = restored.length
    }
    lastDocSnapshotRef.current = editor?.getText() || ''

    // Reset doc scroll to top
    requestAnimationFrame(() => {
      if (request !== navigation.current) return
      const docBody = document.querySelector('.doc-body')
      if (docBody) docBody.scrollTop = 0
    })

    // Auto-open doc immediately
    setTimeout(() => {
      if (request !== navigation.current) return
      const newStates: Record<string, AgentState> = {}
      currentAgents.forEach(a => {
        newStates[a.name] = { status: 'reading', inDoc: true }
      })
      setAgentStates(prev => ({ ...prev, ...newStates }))
      orchestratorRef.current?.trigger('doc-opened')
      // Welcome message if chat is empty
      if (messagesRef.current.length === 0 && currentAgents.length > 0) {
        const lead = currentAgents[0]
        const roles = currentAgents.map(a => {
          const role = a.persona.split('.')[0].replace(/^You are \w+, /, '')
          return `${a.name} (${role})`
        }).join(', ')
        setMessages(prev => {
          if (prev.length > 0) return prev
          return [{ id: uid(), from: lead.name, text: `Ready to collaborate. Your team: ${roles}. @mention any of us, or just start writing and we'll review as you go.`, time: now() }]
        })
      }
    }, 300)
    refreshSessions()
  }

  const handleTemplatePick = async (starter: { title: string, template: import('../types').DocTemplate, agents: AgentConfig[] }) => {
    const session = await createSession(starter.title, starter.template)
    events.sessionCreated(starter.template, starter.agents.length)
    events.templatePicked(starter.template, starter.agents.map(a => a.name))
    return handleSessionSelect(session, starter.agents)
  }

  const handleGoogleImport = async (file: GoogleDocFile) => {
    try {
      const { data: { session: authSession } } = await supabase.auth.getSession()
      const token = authSession?.provider_token
      if (!token) {
        alert('Google session expired. Please sign out and back in.')
        return
      }

      const exportRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${file.id}/export?mimeType=text/html`,
        { headers: { Authorization: `Bearer ${token}` } },
      )
      if (!exportRes.ok) {
        console.error('[import] export failed:', exportRes.status)
        alert('Failed to export document from Google Drive')
        return
      }

      const rawHtml = await exportRes.text()
      const bodyMatch = rawHtml.match(/<body[^>]*>([\s\S]*)<\/body>/i)
      let html = bodyMatch ? bodyMatch[1] : rawHtml
      html = html.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
      html = html.replace(/<span[^>]*>/gi, '').replace(/<\/span>/gi, '')
      html = html.replace(/\s+(class|style|id|data-[a-z-]+)="[^"]*"/gi, '')
      html = html.trim()

      const title = file.name.replace(/\.gdoc$|\.docx?$/i, '')
      const session = await createSession(title, 'blank')

      await saveDocument(session.id, html)

      handleSessionSelect(session, [])
    } catch (err) {
      console.error('[import] error:', err)
      alert('Import failed. Check console for details.')
    }
  }

  const resetToHome = useCallback(() => {
    navigation.current++
    setActiveSession(null)
    activeSessionRef.current = null
    setAgentStates({})
    setMessages([])
    setTimeline([])
    setSaveStatus('idle')
    history.pushState(null, '', '/')
  }, [setActiveSession, activeSessionRef, setMessages, setTimeline, setAgentStates, setSaveStatus])

  // URL routing: load session from URL on mount + popstate handling
  useEffect(() => {
    const invalidate = () => ++navigation.current
    const loadRoute = (initial: boolean) => {
      const request = invalidate()
      const m = window.location.pathname.match(/^\/s\/([a-f0-9-]+)$/)
      if (m) {
        getSession(m[1]).then(session => {
          if (request === navigation.current && session) handleSessionSelect(session, [])
        }).catch(() => {
          if (initial && request === navigation.current) history.replaceState(null, '', '/')
        })
      } else if (!initial) {
        setActiveSession(null)
        activeSessionRef.current = null
      }
    }
    loadRoute(true)
    const onPopState = () => {
      window.scrollTo(0, 0)
      loadRoute(false)
    }
    window.addEventListener('popstate', onPopState)
    return () => {
      invalidate()
      window.removeEventListener('popstate', onPopState)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Sync page title
  useEffect(() => {
    document.title = activeSession?.title
      ? `${activeSession.title} — Markup`
      : 'Markup'
  }, [activeSession?.title])

  return {
    sessions,
    setSessions,
    renameSession,
    sessionsLoaded,
    activeAgents,
    setActiveAgents,
    handleSessionSelect,
    handleTemplatePick,
    handleGoogleImport,
    resetToHome,
    refreshSessions,
  }
}
