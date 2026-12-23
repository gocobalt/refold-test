"""Auto learning in the plugin, decided on the user's machine: which finished call marks a build stage, whether the
auto-learning agent may start, and what it may call. No server call and no model call: Refold only serves the rubric
(``CAPTURE_LEARNINGS mode=auto``), whose answer these hooks read. Stdlib only.
"""

from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path
from typing import Any

from .hooks import HookEvent, Outcome
from .risky import _VERSIONED, _WRITE_HALVES, catalog_name

AGENT = "refold:auto-learning"
MAX_RUNS = 3
REVIEW_ABOVE = 5
#: Stage → its label in the hook's line.
STAGES: dict[str, str] = {
    "discovery": "discovery saved",
    "map": "process map approved",
    "spec": "spec published",
    "code": "code generated",
    "test": "test run passed",
    "publish": "published",
    "connector": "connector saved",
    "report": "test report saved",
    "analysis": "error analysis written",
    "mapping": "mapping finalized",
    "node": "node run passed",
    "match": "schemas matched",
    "playbook": "resolution playbook read",
}
_FILE_TOOLS = frozenset({"write_file", "edit_file"})
#: The connector actions that save something a later build reads; a test, a check or a delete proves nothing new.
_CONNECTOR_SAVES = {
    "ManageConnector": frozenset({"SETUP", "PUBLISH", "CREATE_POLLING_TRIGGER", "UPDATE_POLLING_TRIGGER"}),
    "ManageAction": frozenset({"ADD", "UPDATE"}),
    "ManageWebhookTrigger": frozenset({"CREATE", "UPDATE"}),
}
#: Catalog tool → (stage, the result field that says it worked, the actions that count: ``None`` is any).
_RULES: dict[str, tuple[str, str, frozenset[str] | None]] = {
    "GEN_DOC": ("spec", "success", None),
    "GENERATE_CODE": ("code", "compilation_success", None),
    "MANAGE_EXECUTION": ("test", "success", frozenset({"", "EXECUTE"})),
    **{tool: ("publish", "success", frozenset({"PUBLISH"})) for tool in sorted(_VERSIONED)},
    **{tool: ("connector", "success", actions) for tool, actions in _CONNECTOR_SAVES.items()},
    "MANAGE_TEST_REPORT": ("report", "success", None),
    "WRITE_REPORT": ("analysis", "persisted", None),
    "FINALIZE_MAPPING": ("mapping", "success", None),
    # The rest of the app's own list (``memory_capture_on_session_end``): a live call to the app, and a diagnosis found.
    "RUN_NODE_IN_WORKFLOW": ("node", "success", None),
    "EXECUTE_PHANTOM_NODE": ("node", "success", None),
    "MATCH_SCHEMAS": ("match", "success", None),
    "GET_RESOLUTION_PLAYBOOK": ("playbook", "available", None),
}
_WIRE = {catalog: wire for wire, catalog in _WRITE_HALVES.items()}
#: Wire names the PostToolUse matcher lists (a test keeps hooks.json in step).
TRIGGER_TOOLS = (*sorted(_FILE_TOOLS), *(_WIRE.get(tool, tool) for tool in _RULES))
#: Refold's own hook lines, anchored on their rule: another rule's note, or text reflected in a result, marks nothing.
_DISCOVERY_SAVED = re.compile(r"^\[hook:discovery_on_write\] \[discovery\] (?!Not saved)", re.MULTILINE)
_MAP_APPROVED = re.compile(r"^\[hook:process_map_on_write\] \[process map\] saved.*?(\d+) approved", re.MULTILINE | re.DOTALL)
_SAVE_NOTE = re.compile(r"^\[hook:project_knowledge_on_write\.post_tool_use\] \[library_saved\] (?=\{)", re.MULTILINE)
_LAYERS = "contracts|behaviours|patterns|skills|use_cases"
_SEGMENT = r"[A-Za-z0-9][A-Za-z0-9_.-]*"
#: Where the agent may write: a library layer's app folder, or that org document's own path.
_DRAFT_FILE = re.compile(rf"/(?:orgs/{_SEGMENT}/(?P<scope>{_SEGMENT})/(?:\.pending/)?(?:{_LAYERS})|(?:{_LAYERS})/(?P<app>{_SEGMENT}))/{_SEGMENT}\.md")
#: A draft's pending path, as a search shows it.
_PENDING_FILE = re.compile(rf"/orgs/{_SEGMENT}/(?P<app>{_SEGMENT})/\.pending/(?P<layer>{_LAYERS})/(?P<name>{_SEGMENT}\.md)")
#: The frontmatter line Refold labels a draft "Auto learning" by: without it the draft reads as a person's.
_MARKED = re.compile(r"\A---\r?\n(?:(?!---).*\r?\n)*?origin:[ \t]*['\"]?auto_learning['\"]?[ \t]*\r?\n")
#: A 24-hex folder under a layer is an installed bundle's id, never an app.
_OBJECT_ID = re.compile(r"[0-9a-f]{24}")
#: Never a scope or an app folder of a draft: each names a store with its own rules.
_RESERVED = frozenset({"memory", "artifacts", "refold"})
_AGENT_READS = frozenset({"SEARCH_INDEX", "read_file", "ls", "glob", "grep", "CAPTURE_LEARNINGS"})

LINE = (
    "Refold learning due ({stages}). If this session has proved something about an application that another build could reuse, "
    "or the user has stated a rule, preference or decision about this Refold workflow or project that is not saved yet, "
    "use the refold:learn skill once when the step you are on is done. Otherwise do nothing, and do not mention this line."
)
REVIEW_LINE = (
    "This session has saved {count} learning drafts to the Refold library ({drafts}). Before your final reply, follow "
    "the `## Review` section of the refold:learn skill once."
)
_DRAFTS_KEPT = 30
#: Sonnet did not load the learn skill from its description alone (live check); this line is what starts it.
LEARN_NOTE = (
    "Refold learning is on for this session. In every turn from now on, this one included: when the session proves "
    "something about an application that another build could reuse (a live call that failed until you corrected it, "
    "a limit or default the docs do not show, a correction from the user), or the user states a rule, preference or "
    "decision about this Refold workflow or project, use the refold:learn skill before your final reply."
)
LEARN_AGAIN = (
    "Refold learning is on: if this turn proves something about an application that another build could reuse, "
    "or the user states a rule, preference or decision about this Refold workflow or project, "
    "use the refold:learn skill before your final reply."
)
#: Live, Sonnet did not act on the line when it came once, mid-turn and before the finding; with two short repeats it did.
TOLD_TIMES = 3
STOP = "Refold {why}: do not use the refold:learn skill again in this session, and do not mention it."
_UNAVAILABLE = "CAPTURE UNAVAILABLE:"
#: The first line of the auto rubric (``bridge_tools.AUTO_RUBRIC``); an older server ignores ``mode`` and never sends it.
_AUTO_RUBRIC = "AUTO LEARNING RUBRIC"
_STATE_TTL_S = 14 * 24 * 3600


def off() -> bool:
    """The user's ``auto_learning`` setting is anything but ``auto`` or unset: a mistyped opt-out still opts out."""
    return os.environ.get("CLAUDE_PLUGIN_OPTION_AUTO_LEARNING", "").strip().lower() not in ("", "auto")


# --- the session's own notes, on this machine ------------------------------------------------------------------


def _path(session_id: str) -> Path | None:
    name = "".join(c for c in session_id if c.isalnum() or c in "-_")
    return Path.home() / ".refold" / "learning" / f"{name}.json" if name else None


def _load(session_id: str) -> dict[str, Any]:
    path = _path(session_id)
    try:
        data = json.loads(path.read_text(encoding="utf-8")) if path else {}
    except (OSError, ValueError):
        data = {}
    return data if isinstance(data, dict) else {}


def _save(session_id: str, state: dict[str, Any]) -> None:
    path = _path(session_id)
    if path is None:
        return
    import tempfile  # here, not at the top: every hook process imports this module, few of them save

    try:
        new = not path.exists()
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".learning.", suffix=".tmp", dir=path.parent)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(state, fh)
        os.replace(tmp, path)
        cutoff = time.time() - _STATE_TTL_S
        for entry in path.parent.iterdir() if new else ():
            if entry.stat().st_mtime < cutoff:
                entry.unlink(missing_ok=True)
    except OSError:
        pass


def _drafts(state: dict[str, Any]) -> dict[str, str]:
    """Pending path → "<kind> <id>" of each draft the agent saved in this session."""
    drafts = state.get("drafts")
    return drafts if isinstance(drafts, dict) else {}


# --- reading a finished call -----------------------------------------------------------------------------------


def _text(response: Any) -> str:
    if isinstance(response, str):
        return response
    blocks = response if isinstance(response, list) else [response] if isinstance(response, dict) else []
    return "\n".join(str(b.get("text") or "") for b in blocks if isinstance(b, dict))


def _result(text: str) -> dict[str, Any]:
    """The tool's own JSON result ({} when it is not one); hook lines after it are not part of it."""
    try:
        payload = json.loads(text.split("\n[hook:")[0])
    except ValueError:
        return {}
    return payload if isinstance(payload, dict) else {}


def _flag(value: Any) -> bool:
    return str(value).strip().lower() == "true"


def stage_for(tool_name: str, args: dict[str, Any], text: str) -> str | None:
    """The stage this finished call marks; ``None`` for every other call."""
    tool = catalog_name(tool_name)
    if tool in _FILE_TOOLS:
        path = str(args.get("file_path") or "").strip()
        if path.startswith("/artifacts/discovery/") and path.endswith(".json"):
            return "discovery" if _DISCOVERY_SAVED.search(text) else None
        approved = _MAP_APPROVED.search(text) if path.endswith("/process-map.json") else None
        return "map" if approved and int(approved.group(1)) > 0 else None
    stage, worked, actions = _RULES.get(tool, ("", "", None))
    if not stage or (actions is not None and str(args.get("action") or "").strip().upper() not in actions):
        return None
    if (stage == "code" and _flag(args.get("refresh_from_saved"))) or (stage == "test" and not _flag(args.get("test_mode"))):
        return None
    result = _result(text)
    if result.get(worked) is not True or (stage == "spec" and result.get("status") != "published"):
        return None
    return stage


# --- the hooks -------------------------------------------------------------------------------------------------


def _off_reason(state: dict[str, Any]) -> str:
    """Why learning is off for this session, "" when it is on."""
    if off():
        return "learning is off in the plugin's settings"
    return f"learning is off ({state['off']})" if state.get("off") else ""


def _blocked(state: dict[str, Any]) -> str:
    """Why the auto-learning agent may not start in this session, "" when it may."""
    if not state.get("refold"):
        # The plugin is on in every repo: what an unrelated session proves is not Refold's to save.
        return _off_reason(state) or "learning is only for sessions that use Refold tools, and this one has not"
    limit = "learning has reached its limit for this session" if int(state.get("runs") or 0) >= MAX_RUNS else ""
    return _off_reason(state) or limit


def _learn_line(state: dict[str, Any], event: HookEvent, *, repeat: bool = False) -> str:
    """The line that tells the main session when to learn, when it is owed: the session uses Refold and was not told.
    With ``repeat``, a short form follows on the next calls, up to ``TOLD_TIMES`` in all."""
    told = int(state.get("told") or 0)
    if event.raw.get("agent_id") or not state.get("refold") or state.get("off") or told >= (TOLD_TIMES if repeat else 1):
        return ""
    state["told"] = told + 1
    return LEARN_AGAIN if told else LEARN_NOTE


def on_refold_call(event: HookEvent) -> str:
    """PreToolUse on a Refold tool: mark the session as one that uses Refold, and answer the learn line on the main
    session's first calls. The auto-learning agent's own calls mark nothing."""
    if off() or not event.session_id or str(event.raw.get("agent_type") or "") == AGENT:
        return ""
    state = _load(event.session_id)
    before = dict(state)
    state["refold"] = True
    line = _learn_line(state, event, repeat=True)
    if state != before:
        _save(event.session_id, state)
    return line


def session_note(event: HookEvent) -> str:
    """SessionStart: the learn line again for a session already using Refold (resumed, or compacted away)."""
    state = {} if off() or not event.session_id else _load(event.session_id)
    return LEARN_NOTE if state.get("refold") and not state.get("off") else ""


def on_post_tool_use(event: HookEvent) -> Outcome:
    """PostToolUse on the trigger tools and ``Agent``: say once that a stage is due for learning, and past five
    drafts ask for a review. A stage reached in a subagent waits for the main session's next answer."""
    raw = event.raw
    if off() or not event.session_id:
        return Outcome.none()
    tool_name = str(raw.get("tool_name") or "")
    text = "" if tool_name == "Agent" else _text(raw.get("tool_response"))
    args = raw.get("tool_input") if isinstance(raw.get("tool_input"), dict) else {}
    state = _load(event.session_id)
    before = json.dumps(state, sort_keys=True)
    if str(raw.get("agent_type") or "") == AGENT:
        _note_agent_call(state, catalog_name(tool_name), text, str(raw.get("agent_id") or ""), str(args.get("file_path") or ""))
        lines: list[str] = []
    else:
        stage = None if tool_name == "Agent" else stage_for(tool_name, args, text)
        if stage and stage not in state.get("seen", []):
            state["seen"] = [*state.get("seen", []), stage]
            state["due"] = [*state.get("due", []), stage]
        lines = [] if raw.get("agent_id") else [*filter(None, [_learn_line(state, event)]), *_due_lines(state)]
    if json.dumps(state, sort_keys=True) != before:
        _save(event.session_id, state)
    return Outcome.context(" ".join(lines), "PostToolUse") if lines else Outcome.none()


def _apps(scope: str) -> list[str]:
    return sorted(set(scope.split("__")))


def _created_draft(text: str, file_path: str) -> tuple[str, str] | None:
    """``(path, "<kind> <id>")`` of the pending draft this write created, from Refold's save note: its path must be
    the pending twin of the path written (same apps, layer and name), so a note-shaped string grants nothing else."""
    note = _SAVE_NOTE.search(text)
    if not note:
        return None
    try:
        saved, _ = json.JSONDecoder().raw_decode(text, note.end())
    except ValueError:
        return None
    if not isinstance(saved, dict) or saved.get("action") != "created" or saved.get("status") != "pending_review":
        return None
    url, parts = str(saved.get("content_url") or ""), file_path.strip("/").split("/")
    twin = re.fullmatch(rf"/orgs/{_SEGMENT}/(?P<app>{_SEGMENT})/\.pending/(?P<layer>{_LAYERS})/(?P<name>{_SEGMENT}\.md)", url)
    if not twin or len(parts) != 3 or (twin["layer"], _apps(twin["app"]), twin["name"]) != (parts[0], _apps(parts[1]), parts[2]):
        return None
    return url, f"{saved.get('kind') or twin['layer']} {saved.get('id') or ''}".strip()


def _note_agent_call(state: dict[str, Any], tool: str, text: str, agent_id: str, file_path: str) -> None:
    if tool == "CAPTURE_LEARNINGS":
        if text.startswith(_UNAVAILABLE):
            state["off"] = text[len(_UNAVAILABLE) :].strip()[:200]
        elif not text.startswith(_AUTO_RUBRIC):
            state["off"] = "this Refold server does not serve auto learning"
        elif agent_id and agent_id not in state.get("rubric", []):
            state["rubric"] = [*state.get("rubric", []), agent_id]
    elif tool in _FILE_TOOLS and (draft := _created_draft(text, file_path)):
        state["drafts"] = dict(list({**_drafts(state), draft[0]: draft[1]}.items())[-_DRAFTS_KEPT:])


def _due_lines(state: dict[str, Any]) -> list[str]:
    lines, due = [], state.get("due") or []
    if due:
        state["due"] = []
        if not _blocked(state):
            lines.append(LINE.format(stages=", ".join(STAGES[s] for s in due if s in STAGES)))
    drafts = _drafts(state)
    if len(drafts) > REVIEW_ABOVE and not state.get("review_asked"):
        state["review_asked"] = True
        lines.append(REVIEW_LINE.format(count=len(drafts), drafts="; ".join(f"{label} at {path}" for path, label in drafts.items())))
    return lines


def on_agent_start(event: HookEvent) -> Outcome:
    """PreToolUse on ``Agent``: the auto-learning agent is refused when learning is off or the session is at its
    limit, and counted otherwise. Every other agent passes untouched."""
    args = event.raw.get("tool_input")
    if not isinstance(args, dict) or str(args.get("subagent_type") or "") != AGENT:
        return Outcome.none()
    state = _load(event.session_id)
    why = _blocked(state)
    if why:
        return Outcome.deny(STOP.format(why=why))
    state["runs"] = int(state.get("runs") or 0) + 1
    _save(event.session_id, state)
    return Outcome.none()


def agent_call_refusal(event: HookEvent) -> str | None:
    """PreToolUse inside the auto-learning agent: why this Refold call is refused, ``None`` when it may run. It
    saves only after Refold served THIS run the rubric, which is where the org's Auto Learning toggle is read."""
    raw = event.raw
    if str(raw.get("agent_type") or "") != AGENT:
        return None
    tool = catalog_name(str(raw.get("tool_name") or ""))
    args = raw.get("tool_input") if isinstance(raw.get("tool_input"), dict) else {}
    if tool == "CAPTURE_LEARNINGS" and str(args.get("mode") or "").strip().lower() != "auto":
        return "Call CAPTURE_LEARNINGS with mode=auto: the plain call is the user's own capture."
    if tool in _AGENT_READS:
        return None
    if tool not in _FILE_TOOLS:
        return f"The auto-learning agent only reads, searches and saves drafts: {tool} is not one of its tools."
    path = str(args.get("file_path") or "")
    shape = _DRAFT_FILE.fullmatch(path)
    if not shape or _RESERVED & set(path.split("/")) or _OBJECT_ID.fullmatch(shape["app"] or shape["scope"]):
        return "The auto-learning agent saves only library drafts: /contracts, /behaviours, /patterns, /skills or /use_cases, then the app's folder, then one file."
    state = _load(event.session_id)
    # Own drafts by their pending path alone: the short path still names the document once a reviewer approves it.
    if (path.startswith("/orgs/") or tool == "edit_file") and path not in _drafts(state):
        new = _PENDING_FILE.fullmatch(path) if tool == "write_file" else None
        if new:
            return f"A new draft is written to /{new['layer']}/{new['app']}/{new['name']}, not under /orgs: write it there, unless the search showed a document that already covers the finding."
        return "The auto-learning agent changes only the drafts this session saved: an org document is a person's to patch. Save nothing for this finding."
    why = _off_reason(state)
    if why:
        return STOP.format(why=why)
    if str(raw.get("agent_id") or "") not in state.get("rubric", []):
        return "Call CAPTURE_LEARNINGS with mode=auto first: nothing is saved before it answers with the rubric. If it answers CAPTURE UNAVAILABLE, save nothing and stop."
    if tool == "write_file" and not _MARKED.match(str(args.get("content") or "")):
        return "Add the line `origin: auto_learning` to the draft's frontmatter and write it again: it marks the draft as learned, not written by a person."
    return None


__all__ = ["AGENT", "MAX_RUNS", "REVIEW_ABOVE", "STAGES", "TRIGGER_TOOLS", "agent_call_refusal", "off", "on_agent_start", "on_post_tool_use", "on_refold_call", "session_note", "stage_for"]
