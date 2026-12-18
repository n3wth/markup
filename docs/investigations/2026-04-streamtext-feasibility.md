# Can Gemini stream document edits?

**Park live document writes.** Switching to `streamText` alone would still leave the client waiting for a complete action. An apparent insert can become a review proposal or a chat message before execution. Writing the first tokens into the document would bypass that decision (`src/agent/providers/gemini-provider.ts:68-76`, `src/orchestrator.ts:271-283`, `src/agent-verifier.ts:64-81`).

## Where the wait happens

The Gemini provider builds the prompt and posts `{ prompt }` to `/api/gemini` (`src/agent/providers/gemini-provider.ts:14`, `src/agent/providers/gemini-provider.ts:29-45`). The production handler validates the request, asks for one JSON action and awaits `generateText` with `gemini-3-flash-preview` (`api/gemini.ts:28`, `api/gemini.ts:68-96`, `api/gemini.ts:110-126`).

The handler extracts JSON from the full text, requires an action type, records usage and flushes tracing. It can recover missing document text from another field, including a long `thought` (`api/gemini.ts:32-51`, `api/gemini.ts:128-173`). It sends one JSON response containing `action`, `usage.input`, `usage.output` and `latencyMs`. The provider awaits `res.json()` and returns only action and usage (`api/gemini.ts:185-192`, `src/agent/providers/gemini-provider.ts:68-76`).

The visible pacing comes from the editor. Inserts filter duplicate headings, group list items and write whole blocks. The first operation waits 600 ms and subsequent operations wait 300–700 ms (`src/agent-actions.ts:472-484`, `src/agent-actions.ts:506-521`, `src/agent-actions.ts:610-616`, `src/agent-actions.ts:640-643`). Replacements wait 1.2 seconds, delete the match and insert the replacement string in one call (`src/agent-actions.ts:651-684`, `src/agent-actions.ts:338-343`). Leave the wizard alone. It detects patterns such as TODOs and the heartbeat schedules its scripted chat messages (`src/wizard-of-oz.ts:218-227`, `src/orchestrator.ts:615-640`).

## What a streaming version would need

**API.** For clients that opt in, replace the production `generateText` call with `streamText`. Send newline-delimited JSON events for text deltas, then one final event carrying the existing response or a terminal error. Accumulate the full text on the server for extraction, recovery and final usage reporting. Keep ordinary HTTP errors before the first event (`api/gemini.ts:110-133`, `api/gemini.ts:136-173`, `api/gemini.ts:185-210`). Implement the same contract in Vite. Its separate local route uses `generateObject` with a schema and `gemini-2.5-flash` (`vite.config.ts:119-120`, `vite.config.ts:148-175`).

**Client.** Decode events across network reads in the Gemini provider. Keep its promise pending and the queue occupied until completion. Discard previews on cancellation, error or a missing final event. Pass only the final action through `askAgent`, the verifier and the phase gate to the existing executor (`src/agent/providers/gemini-provider.ts:29-30`, `src/agent.ts:356-366`, `src/agent.ts:380-397`, `src/orchestrator.ts:215-229`, `src/orchestrator.ts:251-283`, `src/orchestrator.ts:417-418`).

**Partial JSON.** There is no `normalizeGeminiResponse` in this path. Neither `extractJSON` nor `verifyAndNormalizeAction` is a chunk parser. A chunk can end inside an escaped string or before the insert position or replacement target arrives. For an early preview, incrementally decode only insert content into a temporary view outside the document. Keep replacements buffered until the target and full replacement are available (`api/gemini.ts:32-51`, `api/gemini.ts:86-96`, `src/agent-verifier.ts:64-81`, `src/agent-actions.ts:645-655`).

**Thought bubble.** Keep the generic thinking state while waiting. Show the short thought at the cursor once the action and target are known. A raw thought can contain the draft itself, and the client trims it to four words after validation (`src/orchestrator.ts:229`, `api/gemini.ts:162-173`, `src/agent.ts:380-392`, `src/agent-actions.ts:492-504`, `src/agent-cursor.ts:173-180`).

**Rate limit.** Keep one slot per generation. The seven seconds run from slot acquisition, so streaming time counts toward the interval. Never reset success on a delta. Map a late rate-limit event to the same 429 error as an HTTP rejection so exponential backoff still applies (`src/agent.ts:30`, `src/agent.ts:356-363`, `src/agent/rate-limiter.ts:29-32`, `src/agent/rate-limiter.ts:54-77`, `src/agent/providers/gemini-provider.ts:55-57`, `src/agent.ts:398-405`).

## Next step

Measure queue start, request start, response completion and first visible block separately. Try shortening the 600 ms delay first. Revisit an insert preview if generation dominates. Server latency alone ends before parsing, tracing flush and editor playback (`src/orchestrator.ts:219-220`, `src/agent/providers/gemini-provider.ts:41-45`, `src/agent/providers/gemini-provider.ts:68`, `api/gemini.ts:128-150`, `src/agent-actions.ts:640-643`).
