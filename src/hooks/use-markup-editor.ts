import { useEffect, useRef } from 'react'
import { useEditor } from '@tiptap/react'
import type { Editor } from '@tiptap/react'
import type { JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import { AgentCursors } from '../agent-cursor'
import { DocMinimap } from '../doc-minimap'
import { saveDocument, updateSessionTitle, publishDocumentEdit, closeDocumentBroadcast, publishPresence, closePresenceBroadcast } from '../lib/session-store'
import type { Session } from '../types'
import type { createOrchestrator } from '../orchestrator'

const EMPTY_DOC = '<h1>Untitled</h1><p></p>'

/**
 * Cadence for broadcasting the author's HTML to connected spectators.
 * Tight enough to feel live (~3 frames/second of type cadence) without
 * flooding the Realtime channel on fast typing. The debounced save to
 * Supabase is still the durable record.
 */
const DOC_BROADCAST_THROTTLE_MS = 300

/**
 * Cadence for broadcasting the author's cursor position. Human selection
 * changes are less frequent than keystrokes, but a lower bound keeps fast
 * dragging from flooding the channel.
 */
const PRESENCE_BROADCAST_THROTTLE_MS = 150

/**
 * Palette for human presence cursors. Distinct from the agent palette
 * (green/red/blue/yellow) so humans don't get mistaken for Aiden/Nova
 * /Lex/Mira. Deterministic by user id so a given user keeps the same
 * color across reconnects.
 */
const HUMAN_COLOR_PALETTE = ['#a78bfa', '#f472b6', '#fb923c', '#34d399', '#60a5fa', '#fbbf24', '#e879f9', '#4ade80']

function humanColorFor(userId: string | null): string {
  if (!userId) return HUMAN_COLOR_PALETTE[0]
  let h = 0
  for (let i = 0; i < userId.length; i++) h = (h * 31 + userId.charCodeAt(i)) >>> 0
  return HUMAN_COLOR_PALETTE[h % HUMAN_COLOR_PALETTE.length]
}

export interface UseMarkupEditorOptions {
  /** View mode makes the editor read-only and skips save/user-edit side effects. */
  isViewMode: boolean
  /** Ref to the orchestrator — doc edits trigger `user-message` when populated. */
  orchestratorRef: React.RefObject<ReturnType<typeof createOrchestrator> | null>
  /** Called when the save lifecycle transitions (saving → saved → idle). */
  setSaveStatus: React.Dispatch<React.SetStateAction<'saved' | 'saving' | 'idle'>>
  /** Capture the owner of each edit before the debounce starts. */
  activeSessionRef: React.RefObject<Session | null>
  /** Session state setter — called when the doc's H1 changes. */
  setActiveSession: React.Dispatch<React.SetStateAction<Session | null>>
  /** Toast surface for user-facing save errors. */
  toast: (opts: { type: 'error'; message: string }) => void
  /** Debounce before persisting to Supabase after a keystroke. */
  docSaveDebounceMs: number
  /** Debounce before typed doc content is surfaced to the orchestrator. */
  docEditReactDebounceMs: number
  /** How long "Saved" stays visible in the header before fading. */
  savedStatusFadeMs: number
  /** Current user's id — used to seed the presence color and identify the author to spectators. Null for anonymous/localhost. */
  userId?: string | null
  /** Display name for the author. Falls back to 'Anonymous' when absent. */
  userName?: string | null
}

interface PendingDocument {
  html: string
  timer: number
  writing?: Promise<void>
}

export interface UseMarkupEditorResult {
  /** Tiptap editor instance (null on first render). */
  editor: Editor | null
  /** Mirror ref of the editor — safe to read from async callbacks and other hooks. */
  editorRef: React.RefObject<Editor | null>
  /** Last observed plain-text snapshot; shared with useSession so hydration can seed it. */
  lastDocSnapshot: React.MutableRefObject<string>
  /** A quick return to a session must see edits still waiting for persistence. */
  pendingDocuments: React.RefObject<ReadonlyMap<string, PendingDocument>>
}

/**
 * Owns the Tiptap editor instance, its extensions, and the debounced save /
 * user-edit detection loop that used to live inline in App.tsx.
 *
 * It emits the editor plus refs that other hooks (useSession,
 * useOrchestratorWiring) need to reach into. Session, messaging, and task callbacks
 * are intentionally *not* threaded through here — those belong in sibling
 * hooks.
 *
 * `activeSessionRef` and `setActiveSession` are passed directly — they are
 * owned by `useSessionState`, which is called before this hook so the refs
 * are live by the time the editor mounts.
 */
export function useMarkupEditor(options: UseMarkupEditorOptions): UseMarkupEditorResult {
  const {
    isViewMode,
    orchestratorRef,
    setSaveStatus,
    activeSessionRef,
    setActiveSession,
    toast,
    docSaveDebounceMs,
    docEditReactDebounceMs,
    savedStatusFadeMs,
    userId,
    userName,
  } = options

  const presenceColor = humanColorFor(userId ?? null)
  const presenceName = (userName && userName.trim()) || 'Anonymous'
  const presenceUserId = userId ?? 'local'

  const editorRef = useRef<Editor | null>(null)
  const pendingDocuments = useRef(new Map<string, PendingDocument>())
  const docEditTimer = useRef<number | null>(null)
  const savedStatusTimer = useRef<number | null>(null)
  const lastDocSnapshot = useRef('')
  // Broadcast throttle: we fire the leading edge immediately so the first
  // keystroke after a quiet period is visible, then coalesce further
  // edits into a single trailing send. `lastSent` tracks the last HTML
  // actually sent so we don't re-broadcast byte-identical content.
  const broadcastTimer = useRef<number | null>(null)
  const broadcastLastFireMs = useRef(0)
  const broadcastLastSentHtml = useRef('')
  const broadcastPendingHtml = useRef<string | null>(null)
  const broadcastSessionId = useRef<string | null>(null)
  // Presence broadcast state mirrors the doc-edit throttle: leading edge
  // fires immediately, trailing edge coalesces subsequent moves within
  // the throttle window. `lastSentPos` avoids re-broadcasting identical
  // selections when Tiptap fires spurious selection updates.
  const presenceTimer = useRef<number | null>(null)
  const presenceLastFireMs = useRef(0)
  const presenceLastSentKey = useRef('')
  const presencePending = useRef<{ pos: number; from: number; to: number } | null>(null)
  const presenceSessionId = useRef<string | null>(null)

  const editor = useEditor({
    extensions: [
      StarterKit,
      Placeholder.configure({ placeholder: 'Start writing here. Your AI team will review as you go.' }),
      AgentCursors,
      DocMinimap.configure({
        agentColors: { Aiden: '#30d158', Nova: '#ff6961', Lex: '#64d2ff', Mira: '#ffd60a' },
      }),
    ],
    content: EMPTY_DOC,
    editable: !isViewMode,
    editorProps: {
      attributes: {
        class: `doc-editor${isViewMode ? ' doc-editor-view' : ''}`,
      },
    },
    onUpdate: ({ editor: ed }) => {
      const session = activeSessionRef.current
      if (isViewMode || !session) return
      const html = ed.getHTML()
      // Throttled realtime broadcast to spectators. Runs ahead of the 2s
      // save debounce so connected viewers follow the author live.
      if (html !== broadcastLastSentHtml.current) {
        broadcastPendingHtml.current = html
        broadcastSessionId.current = session.id
        const now = Date.now()
        const elapsed = now - broadcastLastFireMs.current
        const fire = () => {
          const sid = broadcastSessionId.current
          const pending = broadcastPendingHtml.current
          broadcastTimer.current = null
          broadcastPendingHtml.current = null
          if (sid && pending !== null && pending !== broadcastLastSentHtml.current) {
            publishDocumentEdit(sid, pending)
            broadcastLastSentHtml.current = pending
            broadcastLastFireMs.current = Date.now()
          }
        }
        if (elapsed >= DOC_BROADCAST_THROTTLE_MS) {
          // Leading-edge send: first edit after a quiet period goes now.
          if (broadcastTimer.current) { clearTimeout(broadcastTimer.current); broadcastTimer.current = null }
          fire()
        } else if (broadcastTimer.current === null) {
          // Trailing-edge coalesce: within the throttle window, schedule
          // one send at the window boundary with the latest HTML.
          broadcastTimer.current = window.setTimeout(fire, DOC_BROADCAST_THROTTLE_MS - elapsed)
        }
      }
      // A different document may occupy the same editor when this timer fires.
      const doc = ed.state.doc
      const pending = pendingDocuments.current
      const previous = pending.get(session.id)
      clearTimeout(previous?.timer)
      const isActive = () => activeSessionRef.current?.id === session.id
      const timer = window.setTimeout(async () => {
        // Never let an older in-flight write finish after the newer snapshot.
        await draft.writing
        if (pending.get(session.id) !== draft) return
        if (isActive()) setSaveStatus('saving')
        draft.writing = saveDocument(session.id, html)
          .then(() => {
            if (pending.get(session.id) !== draft) return
            pending.delete(session.id)
            if (!isActive()) return
            setSaveStatus('saved')
            if (savedStatusTimer.current) clearTimeout(savedStatusTimer.current)
            savedStatusTimer.current = window.setTimeout(() => {
              if (isActive() && !pending.has(session.id)) setSaveStatus('idle')
            }, savedStatusFadeMs)
          })
          .catch(err => {
            console.error('[App] saveDocument error:', err)
            if (isActive()) setSaveStatus('idle')
            toast({ type: 'error', message: 'Failed to save document' })
          })
        const json = doc.toJSON() as JSONContent
        const h1 = json.content?.find(n => n.type === 'heading' && n.attrs?.level === 1)
        const h1Text = h1?.content?.map(c => c.text || '').join('') || ''
        if (h1Text && h1Text !== session.title) {
          setActiveSession(s => s?.id === session.id ? { ...s, title: h1Text } : s)
          updateSessionTitle(session.id, h1Text).catch(err =>
            console.error('[App] updateSessionTitle error:', err)
          )
        }
      }, docSaveDebounceMs)
      const draft = { html, timer, writing: previous?.writing }
      pending.set(session.id, draft)
      // Detect user typing in doc
      if (docEditTimer.current) clearTimeout(docEditTimer.current)
      docEditTimer.current = window.setTimeout(() => {
        if (!isActive()) return
        const currentText = ed.getText()
        const prev = lastDocSnapshot.current
        if (!prev) { lastDocSnapshot.current = currentText; return }
        let i = 0
        while (i < prev.length && i < currentText.length && prev[i] === currentText[i]) i++
        const added = currentText.slice(i, currentText.length - (prev.length - i))
        lastDocSnapshot.current = currentText
        if (added.trim().length > 15 && orchestratorRef.current) {
          orchestratorRef.current.trigger('user-message', {
            instruction: `The user just typed this in the document: "${added.trim().slice(0, 200)}". React to it — if it's an instruction, follow it. If it's content, build on it.`,
          })
        }
      }, docEditReactDebounceMs)
    },
    onSelectionUpdate: ({ editor: ed }) => {
      // Spectators don't publish presence — they only render others'.
      if (isViewMode) return
      const session = activeSessionRef.current
      if (!session) return
      const { from, to } = ed.state.selection
      const pos = to
      const key = `${pos}|${from}|${to}`
      if (key === presenceLastSentKey.current) return
      presencePending.current = { pos, from, to }
      presenceSessionId.current = session.id
      const fire = () => {
        const sid = presenceSessionId.current
        const pending = presencePending.current
        presenceTimer.current = null
        presencePending.current = null
        if (!sid || !pending) return
        const pendingKey = `${pending.pos}|${pending.from}|${pending.to}`
        if (pendingKey === presenceLastSentKey.current) return
        publishPresence(sid, {
          userId: presenceUserId,
          name: presenceName,
          color: presenceColor,
          pos: pending.pos,
          selectionFrom: pending.from,
          selectionTo: pending.to,
        })
        presenceLastSentKey.current = pendingKey
        presenceLastFireMs.current = Date.now()
      }
      const elapsed = Date.now() - presenceLastFireMs.current
      if (elapsed >= PRESENCE_BROADCAST_THROTTLE_MS) {
        if (presenceTimer.current) { clearTimeout(presenceTimer.current); presenceTimer.current = null }
        fire()
      } else if (presenceTimer.current === null) {
        presenceTimer.current = window.setTimeout(fire, PRESENCE_BROADCAST_THROTTLE_MS - elapsed)
      }
    },
  })

  useEffect(() => { editorRef.current = editor })

  useEffect(() => {
    if (editor) lastDocSnapshot.current = editor.getText()
  }, [editor])

  useEffect(() => {
    const pending = pendingDocuments.current
    return () => {
      for (const { timer } of pending.values()) clearTimeout(timer)
      pending.clear()
      if (savedStatusTimer.current) clearTimeout(savedStatusTimer.current)
      if (docEditTimer.current) clearTimeout(docEditTimer.current)
      if (broadcastTimer.current) clearTimeout(broadcastTimer.current)
      if (presenceTimer.current) clearTimeout(presenceTimer.current)
      const sid = broadcastSessionId.current
      if (sid) closeDocumentBroadcast(sid)
      const psid = presenceSessionId.current
      if (psid) closePresenceBroadcast(psid)
    }
  }, [])

  return { editor, editorRef, lastDocSnapshot, pendingDocuments }
}
