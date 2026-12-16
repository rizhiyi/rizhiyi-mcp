import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';

/**
 * 注解语义分类。
 *
 * 单独建模是为了让「增量写入」和「无法判断」在测试里可区分——按 MCP 规范两者的
 * 四元组取值恰好相同（非只读、非破坏、非幂等、开放世界），只能靠分类名区分。
 */
export type ToolAnnotationClass =
    | 'read_only'
    | 'local_read_only'
    | 'destructive'
    | 'additive'
    | 'default';

const READ_ONLY_PREFIXES = [
    'get_',
    'list_',
    'verify_',
    'evaluate_',
    'query_',
    'trend_',
    'anomaly_',
    'correlation_',
    'period_',
    'root_cause_',
    'log_search_',
    'log_reduce_'
    // 注意：不再包含 'generate_' 与 'data_'。
    // 这两个前缀语义过于宽泛，未来一旦出现真正写盘的 generate_*/data_* 工具，
    // 命中即会被误标为只读。已知的只读 generate_*/data_* 工具
    // （generate_parserrule_draft、data_overview）改由下方覆盖表显式声明。
];

/**
 * 破坏性写入：会删除、覆盖或清空既有配置。
 *
 * 按 MCP 规范，destructiveHint 的语义是“是否对既有环境做破坏性更新”，
 * 而不是“是否写入”。这组操作重复执行不会产生新的额外效果，故 idempotentHint: true。
 */
const DESTRUCTIVE_PREFIXES = [
    'delete_',
    'remove_',
    'replace_',
    'update_'
];

/**
 * 增量写入：只新增资源或绑定，不删除既有内容。
 *
 * 按规范 destructiveHint 应为 false（仅做 additive updates）。
 * 重复执行可能产生新的对象/任务（例如每次 create 都生成新 id），故 idempotentHint: false。
 */
const ADDITIVE_PREFIXES = [
    'create_',
    'add_',
    'clone_'
];

/**
 * 只读且数据完全在本地（仓库文件或内存常量），不访问外部系统。
 * 这类工具的 openWorldHint 应为 false。
 */
const LOCAL_READ_ONLY_EXACT_NAMES = new Set([
    'select_module',
    'select_api_from_module',
    'list_parserrule_references',
    'get_alert_category_reference'
]);

const ANNOTATIONS_BY_CLASS: Record<ToolAnnotationClass, ToolAnnotations> = {
    read_only: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true
    },
    local_read_only: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
    },
    destructive: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true
    },
    additive: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true
    },
    default: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true
    }
};

/**
 * 显式覆盖表：按工具名 keyed，优先于前缀推断。
 *
 * 仅收录“前缀推断会判错”的工具；前缀推断继续作为兜底，新增工具默认走前缀推断。
 * 每项都注明：为什么前缀推断判错 + 该工具的实际语义。
 * 新增工具时务必在此补充语义判断，并同步 python/rizhiyi_mcp/tool_annotations.py。
 */
const TOOL_ANNOTATION_CLASS_OVERRIDES: Record<string, ToolAnnotationClass> = {
    // 前缀推断判错：不命中任何只读前缀，会落入默认分支被标成非只读。
    // 实际语义：自然语言生成 SPL，仅返回文本结果，不落盘、不改服务端状态。
    chat_spl: 'read_only',

    // 前缀推断判错：data_ 已从只读前缀中移除（语义过于宽泛），否则此处会被误标为非只读。
    // 实际语义：指定时间范围内的日志总量与基础统计，纯查询，不落盘。
    data_overview: 'read_only',

    // 前缀推断判错：不命中任何只读前缀，会落入默认分支被标成非只读。
    // 实际语义：告警发送预览（/alerts/preview/submit/）只跑一遍条件匹配与渲染，
    // 明确“并不会真的触发创建”，不创建/更新监控。
    preview_alert: 'read_only',

    // 前缀推断判错：不命中任何前缀，会落入默认分支；但 testrun 很容易被误当成只读的“测试”。
    // 实际语义：按真实查询/窗口跑一遍并“尝试通知”，会向通知渠道发出消息（外部副作用），
    // 故非只读；它不修改监控配置，因此也非破坏性。
    testrun_alert: 'default',

    // 前缀推断已能命中 replace_，这里显式声明以锁定“整体替换 group 绑定会移除既有绑定”的语义。
    replace_pipeline_groups: 'destructive',

    // 前缀推断判错：generate_ 已从只读前缀中移除（语义过于宽泛），否则未来写盘工具会被误标只读。
    // 实际语义：基于样例日志生成 parserrule 初稿，仅返回草稿供人工确认后再 create/update，不落盘。
    generate_parserrule_draft: 'read_only',

    // 原特判，收进覆盖表：gencode_callapi 会执行生成的 API 调用，具备写入副作用。
    gencode_callapi: 'destructive',

    // 数据来自仓库内 docs/parserule.adoc，不访问外部系统。
    list_parserrule_references: 'local_read_only',

    // 纯内存中的 8 类监控模板，不访问外部系统。
    get_alert_category_reference: 'local_read_only'
};

function hasAnyPrefix(name: string, prefixes: string[]): boolean {
    return prefixes.some((prefix) => name.startsWith(prefix));
}

export function classifyToolAnnotations(toolName: string): ToolAnnotationClass {
    // 优先查显式覆盖表。
    const override = TOOL_ANNOTATION_CLASS_OVERRIDES[toolName];
    if (override) {
        return override;
    }

    // 前缀推断仅作兜底。
    if (hasAnyPrefix(toolName, DESTRUCTIVE_PREFIXES)) {
        return 'destructive';
    }

    if (hasAnyPrefix(toolName, ADDITIVE_PREFIXES)) {
        return 'additive';
    }

    if (LOCAL_READ_ONLY_EXACT_NAMES.has(toolName)) {
        return 'local_read_only';
    }

    if (hasAnyPrefix(toolName, READ_ONLY_PREFIXES)) {
        return 'read_only';
    }

    return 'default';
}

export function deriveToolAnnotations(toolName: string): ToolAnnotations {
    return { ...ANNOTATIONS_BY_CLASS[classifyToolAnnotations(toolName)] };
}
