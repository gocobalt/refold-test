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

The panel is a mod (`hooks/ui.json` lists it under `modules`). It shows a document Refold saved, read back from Refold.
It does not watch the conversation: it has no `tool.call` hook.

**What it sends, and where.** Only when you click **Open** or **Refresh**, the mod calls one tool itself with `$.mcp.call`
(`hooks/documents.tsx` line 265). The call goes to this plugin's own Refold MCP server,
`https://api.refold.ai/mcp/plugin/claude`, over your sign-in. It sends the document's ids, taken from the saved
document's button, never text from the conversation or your files.

**What each call does on Refold** (Refold's own tools, which the directory does not know):

| Call | Sends | What Refold does with it | Returns |
|---|---|---|---|
| `MANAGE_CONTEXT` `action=get include_plan=true target=workflow:<id>` | the workflow id | Reads the workflow's saved plan. It does not change which workflow your session works on. The first time your session looks at that workflow, Refold copies the workflow's files into your session's Refold workspace (it never overwrites one). Not recorded in the tool audit log | the plan |
| `MANAGE_TEST_REPORT` `action=get report_id=<id>` | the report id | Reads the saved test report. Changes nothing | the report |
| `GET_MAPPING` `policy_id limit offset` | the mapping id, page size and offset | Reads the saved field mapping, up to 200 rows a page. Changes nothing | one page of the mapping |
| `read_file` `file_path` | the saved file's path in Refold | Reads that file from your org's Refold storage. Changes nothing | the file's text |

Refold records each `MANAGE_TEST_REPORT`, `GET_MAPPING` and `read_file` call (tool name, arguments, result) in your
organization's tool audit log, and keeps a short note of it in the session's history, as it does for every such call.

**What it keeps.** Nothing in Claude Code's stored data: the open document (its kind, ids, title and the text it last
loaded) stays in the panel's memory and is gone when the plugin reloads. It sends only the ids in the table above,
which came from Refold in the first place.

### Stores

The document panel keeps the document it shows in memory while Claude Code runs. Nothing is written to disk.

## Privacy

The plugin collects no data. Refold's privacy policy: https://refold.ai/privacy-policy

## Support

https://www.refold.ai/contact-us
