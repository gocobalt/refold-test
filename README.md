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

- **Runs:** one shell script, `hooks/ask-irreversible.sh`, before a call to a Refold tool that cannot be undone
  (`RETRY_DLQ_MESSAGES`, `RETRY_NODE`, `resolve_dlq_message`, `update_dlq_message`, `set_dlq_analyses`,
  `RUN_DESTINATION_WORKFLOW`). It always prints the same answer: ask the user to confirm the call. It reads
  nothing and never answers allow or deny.
- **Sends:** nothing. The hook makes no network call. The Refold MCP server is reached only by Claude's own tool calls.
- **Stores:** nothing.

## Privacy

The plugin collects no data. Refold's privacy policy: https://refold.ai/privacy-policy

## Support

https://www.refold.ai/contact-us
