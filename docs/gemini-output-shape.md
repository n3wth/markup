# Gemini 3 Flash response recovery

## Normal path

The proxy asks `gemini-3-flash-preview` for one bare JSON object. For an `insert`, it requests a section position or `end`, the full paragraphs in `content`, and a brief `chatBefore`. It limits `thought` to four words in the prompt. (`api/gemini.ts:28`, `api/gemini.ts:83-96`, `api/gemini.ts:110-112`)

The proxy trims `result.text` and tries `JSON.parse`. The first successful parse ends extraction. The handler checks only for a truthy action and a truthy `type` before proceeding. (`api/gemini.ts:32-52`, `api/gemini.ts:128-134`)

## Recovering JSON from text

| Symptom | Trigger | Recovery | Source |
| --- | --- | --- | --- |
| Markdown surrounds the JSON | Direct parsing fails and a triple-backtick fence matches | Trim and parse the first fenced body, allowing a lowercase `json` label. | `api/gemini.ts:35-42` |
| Extra text surrounds an object | Earlier attempts fail and a closing brace follows the first opening brace | Parse the entire span from the first `{` through the last `}`. Multiple objects can make that span invalid. | `api/gemini.ts:38-51` |

**Truncated output.** Neither fallback completes partial JSON. If extraction fails or the parsed value lacks a truthy `type`, the proxy logs up to 500 characters and throws a parse error. That error returns HTTP 500 with `PROXY_ERROR`. (`api/gemini.ts:32-52`, `api/gemini.ts:129-134`, `api/gemini.ts:193-210`)

## Recovering document text

The proxy copies fields in order. It leaves the source field intact and skips the copy when the destination is truthy. (`api/gemini.ts:154-160`)

| Symptom | Trigger | Recovery | Source |
| --- | --- | --- | --- |
| Insert text appears in `afterText` | `insert` with falsy `content` and truthy `afterText` | Copy `afterText` to `content`. | `api/gemini.ts:155-157` |
| Proposed insertion text appears in `content` | `propose_edit` with `editKind` equal to `insert`, falsy `afterText` and truthy `content` | Copy `content` to `afterText`. | `api/gemini.ts:158-160` |
| A long `thought` may hold the missing text | Both fields are falsy, `thought` is a string longer than 100 characters and the type is `insert` or `propose_edit` | Copy the full string to `content` for `insert` or `afterText` for any `propose_edit`, regardless of `editKind`. Keep the first four whitespace-split entries in `thought`, joined by spaces. | `api/gemini.ts:162-173` |

The prompt warns against putting paragraphs in `reasoning`, but the proxy never recovers text from that field. An action can still return HTTP 200 with both document fields empty. (`api/gemini.ts:96`, `api/gemini.ts:152-192`)

## Known unknowns

- Which fallbacks still fire on Gemini 3 Flash? The Gemini 2.5 comment concerns prompt length. The handler gives no per-model history for the extraction or field repairs. (`api/gemini.ts:9-12`, `api/gemini.ts:28`, `api/gemini.ts:32-52`, `api/gemini.ts:154-173`)
- How often does the model emit `propose_edit`? The proxy's appended type list names `propose`, while both proposal repairs check for `propose_edit`. (`api/gemini.ts:86-87`, `api/gemini.ts:158-171`)
- How reliably does a long `thought` identify document text? The fallback checks length without inspecting the meaning of the string. (`api/gemini.ts:162-173`)
