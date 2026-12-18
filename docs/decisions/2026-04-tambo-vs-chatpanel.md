# Keep TamboChat as the only chat panel

Proposed for #144

## Context

`1f15815` extracted `ChatPanel` from `App`. The panel displayed team messages and delegated sends to `onSend` (`src/components/ChatPanel.tsx` at `520eb24`, lines 6–17, 90 and 110–124). In `0514b29`, `App` switched to `TamboChat` to add slash commands and generative replies. The old file remained until `ab2782d` removed it in PR #190.

At `fd3456a`, [App mounts TamboChat inside TamboProvider](../../src/App.tsx#L657-L681). [One timeline](../../src/components/TamboChat.tsx#L225-L231) combines two sources.

- Ordinary messages go to [the orchestrator](../../src/App.tsx#L280-L294). For active sessions, [Supabase stores team history in `chat_messages`](../../src/lib/session-store.ts#L449-L479).
- [Slash commands and @Tambo mentions](../../src/components/TamboChat.tsx#L189-L202) use [Tambo thread hooks](../../src/components/TamboChat.tsx#L97-L99) from [`@tambo-ai/react`](../../src/components/TamboChat.tsx#L1-L3). The [component registry](../../src/lib/tambo.ts#L4-L15) imports from `components/generative`. The separate [thread controls](../../src/components/tambo/thread-history.tsx#L1-L7) use `@tambo-ai/react-ui-base`. [Both packages are direct dependencies](../../package.json#L32-L34).

## Options considered

- **A. Remove Tambo.** This eliminates the SDK thread but requires replacing or dropping commands and [interactive replies](../../src/components/TamboChat.tsx#L404-L411).
- **B. Retire ChatPanel.** Keep one composer for both routes and preserve team history. The two sources still need separate handling.
- **C. Keep both panels.** Restoring ChatPanel would duplicate input and message rendering without adding a new way to reach the team.

## Decision

Choose **B**. Keep `TamboChat` as the sole chat UI. Keep the orchestrator and Supabase responsible for team chat. Use the Tambo thread for explicit assistant requests.

## Consequences

PR #190 completed the removal. No second deletion or history migration is needed for #144. Test both routes through Enter and the [send button](../../src/components/TamboChat.tsx#L352-L363) when changing the composer. Track any cleanup of `components/tambo` separately after checking imports. No separate follow-up issue ID was found in local history.

Oliver has final say.
