# Starter preset audit

Five of six starters define 23 tasks in `src/task-presets.ts`. Users can remove tasks before confirmation. Ratings assess each title because tasks have no description. An asterisk marks a missing heading. A dash means no anchor.

## Product Brief (`product-brief`)

The `prd` template opens with **Product Requirements Document**. Problem, Goal and Proposed Solution contain guiding questions. User Stories and Success Metrics have examples. Open Questions has an empty bullet.

|Task|Agents|Anchor|Quality|
|---|---|---|---|
|Nail down who this is for|Nova|Target Audience*|vague|
|Write the problem statement with real pain points|Aiden, Nova|Problem Statement*|good|
|Draft technical requirements and constraints|Aiden|Technical Constraints*|good|
|Map the competitive landscape|Nova|Competitive Landscape*|vague|
|Final pass: clean it up|Aiden, Nova|—|bad|

## Technical Spec (`tech-spec`)

The `tech-spec` template opens with **Technical Specification**. Overview, Architecture, Data Model and API Design contain prompts. Implementation Plan has two phase placeholders. Risks and Mitigations has an empty bullet.

|Task|Agents|Anchor|Quality|
|---|---|---|---|
|Set the system overview and goals|Aiden|Overview|good|
|Draft architecture and component design|Aiden|Architecture|good|
|Spec the API contracts and data models|Aiden|API Design|good|
|Flag compliance and risk factors|Lex|Compliance*|vague|
|Final pass: clean it up|Aiden, Lex|—|bad|

## Design Review (`design-review`)

Uses the same `prd` document as Product Brief. It contains no design or user flow to review.

|Task|Agents|Anchor|Quality|
|---|---|---|---|
|Walk the user flow, note what feels off|Mira|User Flow*|vague|
|Check visual hierarchy and accessibility|Mira|Visual Design*|good|
|Pressure-test product-market fit|Nova|Market Fit*|vague|
|Write the recommendations — actionable ones|Mira, Nova|Recommendations*|vague|

## Meeting Notes (`meeting-notes`)

The `meeting-notes` template opens with **Meeting Notes**. Attendees, Agenda, Decisions and Action Items have empty bullets. Discussion has an empty paragraph.

|Task|Agents|Anchor|Quality|
|---|---|---|---|
|Capture the key discussion points|Nova|Discussion|good|
|Pull out the decisions that got made|Nova|Decisions|good|
|List action items with owners on them|Aiden|Action Items|good|
|Round up the open questions|Aiden, Nova|Open Questions*|good|

## Full Team (`full-team`)

Uses the same `prd` document as Product Brief. No task targets a heading.

|Task|Agents|Anchor|Quality|
|---|---|---|---|
|Set scope and objectives|Nova|—|good|
|Draft the core content sections|Aiden, Nova|—|bad|
|Legal and compliance sweep|Lex|—|vague|
|Check UX and presentation|Mira|—|vague|
|Cross-team review — final polish|Aiden, Nova, Lex, Mira|—|bad|

## Blank Canvas (`blank`)

The `blank` template opens with **Untitled** and an empty paragraph. Aiden is present. No tasks are seeded.

## Overall notes

- **Demo-ready with context.** Technical Spec and Meeting Notes each match three of four anchors. Supply a system brief or meeting transcript. Blank Canvas works for an unstructured demo.
- **Needs work.** Product Brief and Design Review miss every anchor. Full Team needs explicit deliverables and review criteria.
- **Broken mappings.** Ten of 16 anchors lack matching headings. Use Problem for Problem Statement, Risks and Mitigations for Compliance, and give Data Model its own task. Add Open Questions to Meeting Notes.
- **Runtime gaps.** `src/agent.ts` omits anchors from the work-plan prompt. In `src/App.tsx`, the separate template picker bypasses task seeding entirely.
