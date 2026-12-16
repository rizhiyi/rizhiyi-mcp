from __future__ import annotations

from rizhiyi_mcp.tool_annotations import classify_tool_annotations, derive_tool_annotations


def _annotations(name: str) -> dict[str, bool]:
    return derive_tool_annotations(name)


def test_data_overview_is_read_only() -> None:
    assert classify_tool_annotations("data_overview") == "read_only"
    assert _annotations("data_overview") == {
        "readOnlyHint": True,
        "destructiveHint": False,
        "idempotentHint": True,
        "openWorldHint": True,
    }


def test_additive_writes_are_not_marked_destructive() -> None:
    for name in (
        "create_alert",
        "create_dashboard_from_template",
        "add_agents_to_group",
        "clone_dashboard_tab",
    ):
        assert classify_tool_annotations(name) == "additive", name
        annotations = _annotations(name)
        assert annotations["readOnlyHint"] is False
        assert annotations["destructiveHint"] is False


def test_destructive_writes_are_destructive_and_idempotent() -> None:
    for name in ("delete_alert", "remove_dashboard_panel", "replace_pipeline_groups", "update_alert"):
        assert classify_tool_annotations(name) == "destructive", name
        annotations = _annotations(name)
        assert annotations["destructiveHint"] is True
        assert annotations["idempotentHint"] is True


def test_local_reference_tools_are_closed_world() -> None:
    for name in ("list_parserrule_references", "get_alert_category_reference"):
        assert classify_tool_annotations(name) == "local_read_only", name
        assert _annotations(name)["openWorldHint"] is False


def test_remote_read_only_tools_stay_open_world() -> None:
    for name in ("list_alerts", "get_alert_detail", "log_search_sheet", "log_reduce_pattern"):
        assert _annotations(name)["readOnlyHint"] is True
        assert _annotations(name)["openWorldHint"] is True


def test_testrun_alert_stays_conservative_default() -> None:
    assert classify_tool_annotations("testrun_alert") == "default"


def test_unknown_tool_falls_back_to_default() -> None:
    assert classify_tool_annotations("totally_unknown_tool") == "default"
    # data_ / generate_ 不再作为只读前缀，避免未来写盘工具被误标。
    assert classify_tool_annotations("data_future_writer") == "default"
    assert classify_tool_annotations("generate_future_writer") == "default"
