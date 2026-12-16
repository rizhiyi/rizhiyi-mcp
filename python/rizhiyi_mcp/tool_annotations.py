"""工具注解（MCP ToolAnnotations）推导。

与 TypeScript 版 ``ts/src/tool-annotations.ts`` 保持同一套语义分类：

- ``read_only``：只读，数据来自外部系统（openWorldHint=True）。
- ``local_read_only``：只读且数据完全在本地（仓库文件/内存常量），openWorldHint=False。
- ``destructive``：删除、覆盖或清空既有配置，重复执行无额外影响（幂等）。
- ``additive``：只新增资源或绑定，不删除既有内容（destructiveHint=False）。
- ``default``：无法判断，采用最保守取值。

修改规则时请同步 TypeScript 侧，避免双端注解漂移。
"""

from __future__ import annotations

from typing import Literal

ToolAnnotationClass = Literal["read_only", "local_read_only", "destructive", "additive", "default"]

READ_ONLY_PREFIXES = (
    "get_",
    "list_",
    "verify_",
    "evaluate_",
    "query_",
    "trend_",
    "anomaly_",
    "correlation_",
    "period_",
    "root_cause_",
    "log_search_",
    "log_reduce_",
    # 不包含 generate_ / data_：语义过于宽泛，已知的只读工具由覆盖表显式声明。
)

# 破坏性写入：删除/覆盖既有配置；重复执行无额外效果，视为幂等。
DESTRUCTIVE_PREFIXES = (
    "delete_",
    "remove_",
    "replace_",
    "update_",
)

# 增量写入：只新增资源或绑定；重复执行可能产生新对象，非幂等。
ADDITIVE_PREFIXES = (
    "create_",
    "add_",
    "clone_",
)

# 只读且数据完全在本地，openWorldHint 应为 False。
LOCAL_READ_ONLY_EXACT_NAMES = frozenset(
    {
        "select_module",
        "select_api_from_module",
        "list_parserrule_references",
        "get_alert_category_reference",
    }
)

ANNOTATIONS_BY_CLASS: dict[ToolAnnotationClass, dict[str, bool]] = {
    "read_only": {
        "readOnlyHint": True,
        "destructiveHint": False,
        "idempotentHint": True,
        "openWorldHint": True,
    },
    "local_read_only": {
        "readOnlyHint": True,
        "destructiveHint": False,
        "idempotentHint": True,
        "openWorldHint": False,
    },
    "destructive": {
        "readOnlyHint": False,
        "destructiveHint": True,
        "idempotentHint": True,
        "openWorldHint": True,
    },
    "additive": {
        "readOnlyHint": False,
        "destructiveHint": False,
        "idempotentHint": False,
        "openWorldHint": True,
    },
    "default": {
        "readOnlyHint": False,
        "destructiveHint": False,
        "idempotentHint": False,
        "openWorldHint": True,
    },
}

# 显式覆盖表：仅收录前缀推断会判错的工具。
TOOL_ANNOTATION_CLASS_OVERRIDES: dict[str, ToolAnnotationClass] = {
    # 自然语言生成 SPL，仅返回文本，不落盘。
    "chat_spl": "read_only",
    # data_ 已从只读前缀移除，此处显式声明纯统计查询。
    "data_overview": "read_only",
    # 告警发送预览：只跑条件匹配与渲染，不创建/更新监控。
    "preview_alert": "read_only",
    # 告警测试运行：会向通知渠道发消息（非只读），但不改监控配置（非破坏）。
    "testrun_alert": "default",
    # 整体替换 group 绑定会移除既有绑定。
    "replace_pipeline_groups": "destructive",
    # 仅返回 parserrule 初稿，待人工确认后再 create/update。
    "generate_parserrule_draft": "read_only",
    # 会执行生成的 API 调用，具备写入副作用。
    "gencode_callapi": "destructive",
    # 数据来自仓库内 docs/parserule.adoc，不访问外部系统。
    "list_parserrule_references": "local_read_only",
    # 纯内存中的监控类别模板，不访问外部系统。
    "get_alert_category_reference": "local_read_only",
}


def classify_tool_annotations(tool_name: str) -> ToolAnnotationClass:
    override = TOOL_ANNOTATION_CLASS_OVERRIDES.get(tool_name)
    if override is not None:
        return override

    if tool_name.startswith(DESTRUCTIVE_PREFIXES):
        return "destructive"

    if tool_name.startswith(ADDITIVE_PREFIXES):
        return "additive"

    if tool_name in LOCAL_READ_ONLY_EXACT_NAMES:
        return "local_read_only"

    if tool_name.startswith(READ_ONLY_PREFIXES):
        return "read_only"

    return "default"


def derive_tool_annotations(tool_name: str) -> dict[str, bool]:
    """返回 MCP ``ToolAnnotations`` 字段字典（可直接 ``ToolAnnotations(**...)``）。"""
    return dict(ANNOTATIONS_BY_CLASS[classify_tool_annotations(tool_name)])
