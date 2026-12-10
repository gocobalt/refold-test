# Refold Test

A trial plugin from Refold. It adds two harmless tools to Claude so that we can try the Claude
directory's publishing steps end to end. It is not a product and does nothing useful.

## Install

```
/plugin install refold-test --marketplace gocobalt/refold-test
```

## Tools

| Tool | What it does |
|---|---|
| `echo` | Returns the text you give it, unchanged. |
| `ping` | Returns `pong` and the current time. |

Try: "Use the refold-test echo tool to repeat: hello", "Ping the refold-test server", "Echo the word
banana with refold-test".

## What this plugin runs, sends and stores

- **Runs:** `node server/index.js`, a local MCP server that talks to Claude over standard input and
  output. It needs Node.js 18 or later on your machine. It has no dependencies and installs nothing.
- **Sends:** nothing. The server makes no network calls.
- **Stores:** nothing. The server reads and writes no files.

## Privacy

The plugin collects no data. Refold's privacy policy: https://refold.ai/privacy-policy

## Support

https://www.refold.ai/contact-us
