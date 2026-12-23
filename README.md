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
| `scripts/session-header.sh` | When Claude connects to the Refold MCP server (`headersHelper`) | Prints `{}`: no extra header. Reads nothing, sends nothing |
| Document panel (`hooks/documents.tsx`) | When a Refold call saved a plan, mapping, test report or project document | Adds an **Open** button under that call |

No hook ever answers allow.

### Sends to Refold

All of it goes to the Refold MCP server, `https://api.refold.ai/mcp/plugin/claude`, over the connection you signed in to:

| What | When | What it sends |
|---|---|---|
| Memory hooks (`hooks/memory.json`, tool `MEMORY_HOOK`) | Each prompt you send, each answer to a Claude question, the end of each turn, before and after a compaction | Claude Code's session id, and your prompt text or your answers |
| Document panel (tools `MANAGE_CONTEXT`, `MANAGE_TEST_REPORT`, `GET_MAPPING`) | Only when you click **Open** or **Refresh**, or when an open plan is saved again or you answer a question about it | The saved document's ids: workflow id, report id or mapping id. Nothing from your files or this conversation |

### Stores

The document panel keeps the document it shows in memory while Claude Code runs. Nothing is written to disk.

## Privacy

The plugin collects no data. Refold's privacy policy: https://refold.ai/privacy-policy

## Support

https://www.refold.ai/contact-us
