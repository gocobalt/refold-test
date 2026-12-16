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

- **Runs:** nothing. The plugin holds two skill files (instructions for Claude) and no programs,
  scripts, hooks or MCP servers.
- **Sends:** nothing. It makes no network calls.
- **Stores:** nothing. It reads and writes no files.

## Privacy

The plugin collects no data. Refold's privacy policy: https://refold.ai/privacy-policy

## Support

https://www.refold.ai/contact-us
