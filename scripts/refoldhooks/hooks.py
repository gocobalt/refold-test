"""HookEvent, Outcome, HookRouter — Claude Code's hook protocol, in one place.

Claude Code runs a hook command with the event as JSON on stdin and reads the
result from the exit code, stdout and stderr. Handlers here never touch that
protocol: they take a :class:`HookEvent` and return an :class:`Outcome`, and
:class:`HookRouter` renders it:

* ``Outcome.none()``            exit 0, no output: no opinion.
* ``Outcome.context(text)``     exit 0, ``additionalContext`` JSON on stdout
                                (SessionStart / UserPromptSubmit / PostToolUse).
* ``Outcome.ask(why)``         exit 0, PreToolUse ``permissionDecision: ask``: the user
                                confirms the call, even an allowlisted one.
* ``Outcome.deny(why)``        exit 0, PreToolUse ``permissionDecision: deny``: the call is refused.
* ``Outcome.continue_turn(why)``exit 2, ``why`` on stderr: on ``Stop`` this is the
                                documented way to keep Claude going one more turn
                                with ``why`` as the instruction.

Every dispatch fails OPEN: a handler that raises is logged and the turn goes
on with no decision, because a bug in a hook must never wedge a session.
Stdlib only.
"""

from __future__ import annotations

import json
import sys
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from typing import Any, TextIO

from .log import debug


@dataclass(frozen=True)
class HookEvent:
    """The parsed stdin event. Named fields are the ones plugins read; the rest
    stays in ``raw``."""

    name: str
    session_id: str
    stop_hook_active: bool
    cwd: str
    raw: dict[str, Any] = field(default_factory=dict)

    @classmethod
    def read(cls, stream: TextIO) -> HookEvent:
        try:
            text = stream.read()
            data = json.loads(text) if text.strip() else {}
        except Exception:  # noqa: BLE001
            data = {}
        if not isinstance(data, dict):
            data = {}
        return cls(
            name=str(data.get("hook_event_name") or ""),
            session_id=str(data.get("session_id") or ""),
            stop_hook_active=bool(data.get("stop_hook_active")),
            cwd=str(data.get("cwd") or ""),
            raw=data,
        )


@dataclass(frozen=True)
class Outcome:
    """What a handler decided. Build with the classmethods, not the constructor."""

    exit_code: int = 0
    stdout: str = ""
    stderr: str = ""

    @classmethod
    def none(cls) -> Outcome:
        return cls()

    @classmethod
    def context(cls, text: str, event: str) -> Outcome:
        return cls(stdout=json.dumps({"hookSpecificOutput": {"hookEventName": event, "additionalContext": text}}))

    @classmethod
    def ask(cls, reason: str) -> Outcome:
        """PreToolUse: Claude Code asks the user before the call, even for an allowlisted tool."""
        return cls(stdout=json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "ask", "permissionDecisionReason": reason}}))

    @classmethod
    def deny(cls, reason: str) -> Outcome:
        """PreToolUse: the call is refused and Claude sees ``reason``."""
        return cls(stdout=json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}}))

    def with_context(self, text: str, event: str) -> Outcome:
        """This outcome with ``text`` added to Claude's context; unchanged when there is none or it already failed."""
        if not text or self.exit_code:
            return self
        out = json.loads(self.stdout)["hookSpecificOutput"] if self.stdout else {"hookEventName": event}
        return replace(self, stdout=json.dumps({"hookSpecificOutput": {**out, "additionalContext": text}}))

    @classmethod
    def continue_turn(cls, reason: str) -> Outcome:
        return cls(exit_code=2, stderr=reason)


Handler = Callable[[HookEvent], Outcome]


class HookRouter:
    """Name → handler. One per plugin; the plugin CLI calls :meth:`dispatch`."""

    def __init__(self, prog: str) -> None:
        self.prog = prog
        self._handlers: dict[str, Handler] = {}

    def register(self, name: str, handler: Handler) -> HookRouter:
        self._handlers[name] = handler
        return self

    @property
    def names(self) -> list[str]:
        return sorted(self._handlers)

    def dispatch(self, name: str, stdin: TextIO = sys.stdin, stdout: TextIO = sys.stdout, stderr: TextIO = sys.stderr) -> int:
        handler = self._handlers.get(name)
        if handler is None:
            debug(f"{self.prog}: no handler for hook {name!r}")
            return 0
        event = HookEvent.read(stdin)
        try:
            outcome = handler(event)
        except Exception as exc:  # noqa: BLE001 — fail open, leave a trace
            stderr.write(f"{self.prog} hook {name} failed (ignored): {exc!r}\n")
            debug(f"{self.prog}: hook {name} raised {exc!r}")
            return 0
        if outcome.stdout:
            stdout.write(outcome.stdout)
        if outcome.stderr:
            stderr.write(outcome.stderr)
        debug(f"{self.prog}: hook {name} → exit {outcome.exit_code}")
        return outcome.exit_code


__all__ = ["HookEvent", "Outcome", "HookRouter", "Handler"]
