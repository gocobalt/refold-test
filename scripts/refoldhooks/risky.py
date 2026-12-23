"""Refold tool names: the catalog tool a call runs, whatever name the server gave it. Stdlib only.

The risky calls themselves are confirmed by ``hooks/ask-*.sh``, plain shell scripts the Claude directory can read;
``hooks/hooks.json`` names each script's tools.
"""

from __future__ import annotations

# The tools whose PUBLISH puts a version live.
_VERSIONED = frozenset({"MANAGE_WORKFLOW_VERSION", "MANAGE_MAPPING_VERSION"})

# A write half runs its read half's catalog tool, whose actions the hooks read
# (``plugin_mcp/tools/splits.py``; a test keeps them in step).
_WRITE_HALVES = {
    "SET_CONTEXT": "MANAGE_CONTEXT",
    "EXECUTE_WORKFLOW": "MANAGE_EXECUTION",
    "EDIT_WORKFLOW_VERSION": "MANAGE_WORKFLOW_VERSION",
    "EDIT_MAPPING_VERSION": "MANAGE_MAPPING_VERSION",
    "EDIT_DLQ": "MANAGE_DLQ",
    "EDIT_PILOT": "MANAGE_PILOT",
    "SET_LINKED_ACCOUNT": "MANAGE_LINKED_ACCOUNT",
    "EDIT_PROJECT": "MANAGE_PROJECT",
    "EDIT_PORTAL_BRANDING": "MANAGE_PORTAL_BRANDING",
    "SAVE_TEST_REPORT": "MANAGE_TEST_REPORT",
    "COPY_WORKFLOW": "LIST_WORKFLOWS",
    "SET_APPLICATIONS": "SELECT_APPLICATIONS",
    "EditAction": "ManageAction",
    "EditConnector": "ManageConnector",
    "EditWebhookTrigger": "ManageWebhookTrigger",
    "EditApplicationConfig": "ManageApplicationConfig",
    "REVIEW_APP_STUDIO_CANDIDATES": "APP_STUDIO_CANDIDATES",
    "EDIT_APP_STUDIO_RUN": "APP_STUDIO_RUN",
}

# An older server prefixed each tool with its surface (``builder_MANAGE_EXECUTION``); Brain still forwards
# such names from a namespace on an older release.
_LEGACY_SURFACES = ("analysis", "app_studio", "builder", "connector", "mapping", "project", "test_cases", "testing")


def catalog_name(tool_name: str) -> str:
    """The catalog tool a call runs: ``mcp__plugin_refold_refold__EditAction`` → ``ManageAction``, ``…__read_file`` →
    ``read_file``, and an older server's ``…__connector_ManageAction`` → ``ManageAction``."""
    name = tool_name.rsplit("__", 1)[-1]
    for surface in _LEGACY_SURFACES:
        if name.startswith(f"{surface}_") and len(name) > len(surface) + 1:
            name = name[len(surface) + 1 :]
            break
    return _WRITE_HALVES.get(name, name)


__all__ = ["catalog_name"]
