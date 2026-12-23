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

Try: "Use the refold-test echo skill to repeat: hello", "Ping refold-test", "Echo the word banana
with refold-test".

## What this plugin runs, sends and stores

- **Runs:** nothing on your machine. It has two skill files, one remote MCP server and hooks of type
  `mcp_tool` only. No scripts, programs or local commands.
- **Sends:** the hooks call the `PLUGIN_HOOK` tool on the Refold MCP server
  (`https://api.refold.ai/mcp/plugin/claude`) over the connection you signed in to:

  | When | What it sends | What comes back |
  |---|---|---|
  | Before a Refold tool call | session id, tool name, and that call's `action`, `test_mode`, `use_live` | `ask` for a risky call (delete, live run, publish or restore, DLQ retry, auth change), else nothing |
  | Before an `Agent` call | session id, the subagent type | `deny` for the auto-learning agent when learning is off or at its limit, else nothing |
  | After a Refold tool call | session id, tool name | at most a short note for Claude |
  | After a compaction | session id | at most a short note for Claude |

  Hooks never return `allow`. No prompt text, file content or tool result is sent.
- **Stores:** nothing on your machine.

## Privacy

The plugin collects no data. Refold's privacy policy: https://refold.ai/privacy-policy

## Support

https://www.refold.ai/contact-us
