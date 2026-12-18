# Making the seven-second rate limit less visible

## Current behavior

The seven-second interval lives in the client. `askAgent()` waits for a slot before calling the provider (`src/agent.ts:356–363`). The shared limiter records each start time and waits only for the remaining interval. A 429 triggers exponential backoff starting at five seconds and capped at 60 (`src/agent/rate-limiter.ts:29–77`).

The Gemini proxy allows one SDK retry and returns HTTP 429 for rate-limit errors (`api/gemini.ts:110–114,196–202`). It doesn't enforce the seven-second interval.

The orchestrator processes one turn at a time and sets the agent to `thinking` before requesting a response (`src/orchestrator.ts:216–251`). With an immediately available first slot, four requests can start at 0, 7, 14 and 21 seconds. Sustained rounds take at least 28 seconds between first-agent starts. Generation and editing already consume part of each interval.

The main UX problem is that chat displays “is typing” throughout both thinking and typing (`src/components/TamboChat.tsx:267–275`, `src/components/TypingIndicator.tsx:19–30`). Users can't tell whether an agent is waiting, generating or writing.

## Five treatments

Scores estimate perceived improvement from 1 (barely noticeable) to 5 (substantial). Costs are relative implementation estimates.

| Treatment | Cost | Risk | Improvement | Changes `orchestrator.ts` |
| --- | --- | --- | --- | --- |
| Distinguish thinking from typing | Low | Low | 4/5 | No |
| Count down to the next request | Medium | Low | 5/5 | No |
| Surface the latest document activity | Low | Low | 3/5 | No |
| Preview upcoming agents | Medium | Medium | 4/5 | Yes |
| Prioritize approved edits during waits | High | High | 3/5 | Yes |

### 1. Distinguish thinking from typing

Pass the existing status into `TypingIndicator`. Show “Nova is thinking” immediately and reserve “is typing” for actual typing. Suppress the redundant “Thinking...” thought. This gives immediate feedback without inventing a model response. The remaining risk is that long waits still look static.

### 2. Count down to the next request

Expose the later of `lastCallTime + minIntervalMs` and `backoffUntil` through a client-side subscription. Show “Nova starts in 4s” while waiting, then switch to thinking when the slot opens. Clear the countdown on reset or disposal. Keep it separate from the existing error hint (`src/hooks/use-orchestrator-wiring.ts:212–220`). A countdown to completion would overpromise because generation time varies.

### 3. Surface the latest document activity

Show the latest timeline description beside the editor while another agent waits. Today the timeline uses dots and a hover tooltip (`src/components/Timeline.tsx:8–23`). A visible summary gives users something to review during the pause. Label it as previous activity so it can't be mistaken for live progress.

### 4. Preview upcoming agents

Show “Up next” with names from the queue and pending instructions. Refresh the list whenever priorities change. User messages clear queued work and replace pending instructions (`src/orchestrator.ts:539–556`), so a stale preview could promise a turn that never happens.

### 5. Prioritize approved edits during waits

Let an already-approved edit run before a model turn that's still waiting for a slot. Approved edits enter the queue as `directAction` and bypass generation (`src/orchestrator.ts:239–251,659–662`). Ordinary chat has no equivalent shortcut. This requires moving slot coordination ahead of document capture and preserving single-agent execution. Otherwise the next request could use stale text.

## Ship next

Ship **accurate status labels** first, then **the request countdown**. Together they explain the pause and show when it ends without changing turn order or quota usage.

Defer both queue changes because they affect shared scheduling. Skip speculative Gemini calls. The next turn depends on document text, recent chat and prior actions (`src/orchestrator.ts:235–260`). Starting early could spend quota on a response that's already obsolete.
