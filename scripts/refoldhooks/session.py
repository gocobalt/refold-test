"""ClientSession — the ``X-Refold-Session`` id this install sends.

The plugin MCP server keys a session by (server, surface, linked account). A
linked account is the END CUSTOMER's, so several people often share one; the
session header splits them. The id is ``<person>-<window>``:

1. ``REFOLD_SESSION`` (env) wins, so a user can pin a session explicitly.
2. ``<person>`` is a random id minted ONCE per machine user and persisted at
   ``~/.refold/session-id`` (a fixed path on purpose: the MCP ``headersHelper``
   does not receive ``CLAUDE_PLUGIN_DATA`` while hooks do, and every reader
   must land on the same file).
3. ``<window>`` is one partition per Claude Code conversation — measured
   2026-10-06: with one shared id a second window's MANAGE_CONTEXT retargeted
   the first mid-build and its write_file landed in the other window's
   workspace. Claude Code gives its session id only to hooks, so the
   SessionStart hook records ``~/.refold/windows/<claude pid>`` → session id
   (``record_window``) and every reader — headersHelper, hooks —
   resolves the Claude process it runs under and looks it up: ``-s<hash of the
   session id>``. A restart or ``--resume`` keeps the session id, so the
   server keeps the selected workflow and account. Before the hook has
   recorded it (or outside Claude) the Claude process id stands in: ``-p<pid>``.

The Claude process is found by walking up the process tree, not by trusting
the direct parent: a helper started through ``sh -c`` has the shell as parent.

The server validates the value (``[A-Za-z0-9_-]{1,64}``) and only uses it to
narrow the caller's own scope, so it is an identifier, not a credential.
"""

from __future__ import annotations

import hashlib
import os
import re
import secrets
import subprocess
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

HEADER = "X-Refold-Session"
ENV_OVERRIDE = "REFOLD_SESSION"
_ID_FILE = "session-id"
_WINDOWS_DIR = "windows"
_VALID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_WINDOW_SUFFIX = re.compile(r"-[ps][0-9a-f]+$")
_MAX_HOPS = 8
_WINDOW_TTL_S = 30 * 24 * 3600


def _data_dir() -> Path:
    return Path.home() / ".refold"


def _parent_of(pid: int) -> tuple[int, str] | None:
    """``(parent pid, command line)`` of ``pid`` via ``ps`` (POSIX); ``None`` when unknown."""
    try:
        out = subprocess.run(["ps", "-o", "ppid=,args=", "-p", str(pid)], capture_output=True, text=True, timeout=2, check=False).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None
    if not out:
        return None
    ppid, _, args = out.partition(" ")
    try:
        return int(ppid), args.strip()
    except ValueError:
        return None


def _is_claude(args: str) -> bool:
    """The Claude Code CLI itself — the native binary, or ``node``/``bun`` running its script. Judged by
    the executable, never by a substring: plugin paths (``~/.claude/plugins/…``) contain "claude" too."""
    parts = args.split()
    if not parts:
        return False
    exe = Path(parts[0]).name.lower()
    if exe == "claude":
        return True
    if exe in ("node", "bun", "node.exe") and len(parts) > 1:
        script = parts[1].replace("\\", "/").lower()
        return Path(script).name == "claude" or script.endswith("/claude-code/cli.js")
    return False


def claude_pid() -> int:
    """The Claude Code process this one runs under: the nearest ancestor that is the Claude CLI.
    Falls back to the direct parent when none is found (outside Claude, or no ``ps``)."""
    parent = os.getppid()
    pid = parent
    for _ in range(_MAX_HOPS):
        found = _parent_of(pid)
        if found is None:
            break
        ppid, args = found
        if _is_claude(args):
            return pid
        if ppid <= 1:
            break
        pid = ppid
    return parent


def _windows_dir() -> Path:
    return _data_dir() / _WINDOWS_DIR


def record_window(claude_session_id: str) -> None:
    """SessionStart hook: remember which Claude conversation the current Claude process runs, so
    every reader under that process partitions on the conversation, not the process."""
    sid = (claude_session_id or "").strip()
    if not sid:
        return
    directory = _windows_dir()
    try:
        directory.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".window.", suffix=".tmp", dir=directory)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(sid)
        os.replace(tmp, directory / str(claude_pid()))
        # Forget processes long gone; a reused pid is rewritten by its own SessionStart.
        cutoff = time.time() - _WINDOW_TTL_S
        for entry in directory.iterdir():
            if entry.stat().st_mtime < cutoff:
                entry.unlink(missing_ok=True)
    except OSError:
        pass


def _recorded_window(pid: int) -> str | None:
    try:
        sid = (_windows_dir() / str(pid)).read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return sid or None


def _window_suffix(wait_s: float = 0.0) -> str:
    pid = claude_pid()
    deadline = time.monotonic() + wait_s
    sid = _recorded_window(pid)
    while sid is None and time.monotonic() < deadline:
        time.sleep(0.1)
        sid = _recorded_window(pid)
    if sid:
        return "-s" + hashlib.sha256(sid.encode()).hexdigest()[:16]
    return f"-p{pid}"


def _per_window(person_id: str, wait_s: float = 0.0) -> str:
    suffix = _window_suffix(wait_s)
    return (person_id[: 64 - len(suffix)] + suffix) if _VALID.match(person_id) else person_id


@dataclass(frozen=True)
class ClientSession:
    """A resolved session id and where it came from (for ``refold doctor``)."""

    id: str
    source: str  # "env" | "file" | "minted"

    @classmethod
    def resolve(cls, wait_for_window_s: float = 0.0) -> ClientSession:
        """``wait_for_window_s``: how long to wait for the SessionStart hook to record this window —
        the headersHelper can run while that hook is still starting."""
        override = (os.environ.get(ENV_OVERRIDE) or "").strip()
        if _VALID.match(override):
            return cls(override, "env")
        path = _data_dir() / _ID_FILE
        try:
            existing = path.read_text(encoding="utf-8").strip()
            if _VALID.match(existing):
                return cls(_per_window(existing, wait_for_window_s), "file")
        except OSError:
            pass
        minted = secrets.token_hex(16)
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp = tempfile.mkstemp(prefix=f".{_ID_FILE}.", suffix=".tmp", dir=path.parent)  # own temp file per writer
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(minted)
            os.replace(tmp, path)  # atomic: two windows starting together converge on one id
            winner = path.read_text(encoding="utf-8").strip()
            return cls(_per_window(winner if _VALID.match(winner) else minted, wait_for_window_s), "minted")
        except OSError:
            # Unwritable data dir: still send an id, just not a stable one.
            return cls(_per_window(minted, wait_for_window_s), "minted")

    @property
    def person(self) -> str:
        """The per-person part (what the id was before the window suffix)."""
        return _WINDOW_SUFFIX.sub("", self.id)

    def headers(self) -> dict[str, str]:
        return {HEADER: self.id}


__all__ = ["ClientSession", "HEADER", "ENV_OVERRIDE", "claude_pid", "record_window"]
