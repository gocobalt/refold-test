"""Opt-in debug log for hooks and the CLI.

Hooks must not write to stdout/stderr casually (Claude Code interprets both),
so diagnostics go to ``~/.refold/plugin.log`` — and only when ``REFOLD_DEBUG``
is set. Never raises. Stdlib only.
"""

from __future__ import annotations

import os
import time
from pathlib import Path

LOG_PATH = Path.home() / ".refold" / "plugin.log"


def debug(message: str) -> None:
    if not os.environ.get("REFOLD_DEBUG"):
        return
    try:
        LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        with LOG_PATH.open("a", encoding="utf-8") as fh:
            fh.write(f"{time.strftime('%Y-%m-%dT%H:%M:%S')} {message}\n")
    except OSError:
        pass


__all__ = ["debug", "LOG_PATH"]
