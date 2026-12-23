# Refold Test

A trial plugin from Refold. It adds two harmless skills to Claude so that we can try the Claude
directory's publishing steps end to end. It is not a product and does nothing useful.

## Install

```
/plugin install refold-test --marketplace gocobalt/refold-test
```

## Skills

| Skill | What it does |
|---|---|
| `echo` | Claude repeats the text you give it, unchanged. |
| `ping` | Claude answers `pong`. |
| `build-connector` | A copy of the Refold connector-building skill, for checking the directory's rules. |

## What this plugin runs, sends and stores

### Runs on your machine

| What | When | What it does |
|---|---|---|
| `hooks/ask-irreversible.sh` | Before a call to `RETRY_DLQ_MESSAGES`, `RETRY_NODE`, `resolve_dlq_message`, `update_dlq_message`, `set_dlq_analyses`, `RUN_DESTINATION_WORKFLOW` or `EDIT_DLQ` | Prints one fixed answer: ask you to confirm. Reads nothing, sends nothing |
| `hooks/ask-live-change.sh` | Before a call to `PUBLISH_CONNECTOR`, `PUBLISH_WORKFLOW_VERSION`, `RESTORE_WORKFLOW_VERSION` or `RUN_WORKFLOW_LIVE` | Prints one fixed answer: ask you to confirm. Reads nothing, sends nothing |
| `python3 ${CLAUDE_PLUGIN_ROOT}/scripts/refold session-header` | When Claude connects to the Refold MCP server (`headersHelper`) | Prints the `X-Refold-Session` header: a random id kept in `~/.refold/session-id` plus a hash of the conversation id. Starts no program but `ps` |
| Document panel (`hooks/documents.tsx`) | When a Refold call saved a plan, mapping, test report or project document | Adds an **Open** button under that call |

No hook ever answers allow.

### Sends to Refold

All of it goes to the Refold MCP server, `https://api.refold.ai/mcp/plugin/claude`, over the connection you signed in to:

| What | When | What it sends |
|---|---|---|
| Memory hooks (`hooks/memory.json`, tool `MEMORY_HOOK`) | Each prompt you send, each answer to a Claude question, the end of each turn, before and after a compaction | Claude Code's session id, and your prompt text or your answers |
| Document panel (tools `MANAGE_CONTEXT`, `MANAGE_TEST_REPORT`, `GET_MAPPING`) | Only when you click **Open** or **Refresh**, or when an open plan is saved again or you answer a question about it | The saved document's ids: workflow id, report id or mapping id. Nothing from your files or this conversation |

### The document panel: `hooks/documents.tsx`

The panel is a mod (`hooks/ui.json` lists it under `modules`). It shows a document Refold saved, as Refold returns it
when Claude reads it back. **The panel calls no tool and sends nothing itself.**

**How a document gets into it.** When you click a saved document's button, the panel puts a request in your prompt box
(`$.prompt.fill`), for example: "Show "Implementation plan" in the Refold panel: call MANAGE_CONTEXT with action=get,
include_plan=true, target=workflow:<id>". Nothing is sent until you press Enter. Claude then makes that call, as any
other tool call you can see and approve, and the panel draws its result.

**What it reads.** The results of Claude's own calls to four Refold tools, through a `tool.call` hook, and only for the
document that is open: `MANAGE_CONTEXT` (`include_plan=true`), `MANAGE_TEST_REPORT`, `GET_MAPPING` and `read_file`.
It ignores every other call. To refresh, ask Claude to read the document again.

**What it keeps.** In Claude Code's session state (`state.get` / `state.set`): which document is open (its kind, ids
and title) and the text Refold last returned for it. It never sends any of it anywhere.

### Stores

The document panel keeps the document it shows in memory while Claude Code runs. Nothing is written to disk.

## Privacy

The plugin collects no data. Refold's privacy policy: https://refold.ai/privacy-policy

## Support

https://www.refold.ai/contact-us
