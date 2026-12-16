import assert from 'node:assert/strict';

import { classifyToolAnnotations, deriveToolAnnotations } from '../dist/tool-annotations.js';
import { allTools } from '../dist/tools.js';

const READ_ONLY = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true
};
const LOCAL_READ_ONLY = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
};
const DESTRUCTIVE = {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true
};
const ADDITIVE = {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true
};
const DEFAULT = {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true
};

// 1. 全部已定义工具都必须能拿到完整注解，且注解字段为布尔值。
const names = allTools.map((tool) => tool.name);
assert.ok(names.length > 0, 'allTools 不应为空');
assert.equal(new Set(names).size, names.length, `工具名存在重复: ${JSON.stringify(names)}`);
for (const name of names) {
    const annotations = deriveToolAnnotations(name);
    for (const key of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) {
        assert.equal(typeof annotations[key], 'boolean', `${name} 的 ${key} 不是布尔值`);
    }
}

// 2. 只读工具不得被前缀推断漏掉（data_overview 曾被 data_ 前缀移除后误标为非只读）。
assert.equal(classifyToolAnnotations('data_overview'), 'read_only', 'data_overview 应只读');
assert.deepEqual(deriveToolAnnotations('data_overview'), READ_ONLY, 'data_overview 应只读');
assert.deepEqual(deriveToolAnnotations('chat_spl'), READ_ONLY, 'chat_spl 应只读');
assert.deepEqual(deriveToolAnnotations('preview_alert'), READ_ONLY, 'preview_alert 应只读');
assert.deepEqual(deriveToolAnnotations('generate_parserrule_draft'), READ_ONLY, 'generate_parserrule_draft 应只读');

// 3. 写入工具按“破坏性 / 增量”分组，destructiveHint 不再是“写入即破坏”。
assert.deepEqual(deriveToolAnnotations('testrun_alert'), DEFAULT, 'testrun_alert 应非只读、非破坏性');
assert.deepEqual(deriveToolAnnotations('replace_pipeline_groups'), DESTRUCTIVE, 'replace_pipeline_groups 应破坏性写入');
assert.deepEqual(deriveToolAnnotations('gencode_callapi'), DESTRUCTIVE, 'gencode_callapi 应破坏性写入');
for (const name of ['create_alert', 'create_dashboard_from_template', 'add_agents_to_group', 'clone_dashboard_tab']) {
    assert.deepEqual(deriveToolAnnotations(name), ADDITIVE, `${name} 是增量写入，destructiveHint 应为 false`);
}

// 4. 纯本地只读工具的 openWorldHint 应为 false。
for (const name of ['list_parserrule_references', 'get_alert_category_reference']) {
    assert.deepEqual(deriveToolAnnotations(name), LOCAL_READ_ONLY, `${name} 数据在本地，openWorldHint 应为 false`);
}
assert.deepEqual(deriveToolAnnotations('select_module'), LOCAL_READ_ONLY, 'select_module 应本地只读');
assert.deepEqual(deriveToolAnnotations('select_api_from_module'), LOCAL_READ_ONLY, 'select_api_from_module 应本地只读');

// 5. 前缀兜底行为锁定。
for (const name of ['get_anything', 'list_anything', 'verify_anything', 'query_anything', 'anomaly_anything', 'log_search_anything', 'log_reduce_anything']) {
    assert.deepEqual(deriveToolAnnotations(name), READ_ONLY, `${name} 应命中只读前缀`);
}
for (const name of ['create_anything', 'add_anything', 'clone_anything']) {
    assert.deepEqual(deriveToolAnnotations(name), ADDITIVE, `${name} 应命中增量写入前缀`);
}
for (const name of ['delete_anything', 'remove_anything', 'replace_anything', 'update_anything']) {
    assert.deepEqual(deriveToolAnnotations(name), DESTRUCTIVE, `${name} 应命中破坏性写入前缀`);
}

// 6. 风险前缀仍不在只读集合里：未知 generate_/data_ 一律走默认分支（非只读）。
assert.deepEqual(deriveToolAnnotations('generate_future_writer'), DEFAULT, '未知 generate_* 不应被标为只读');
assert.deepEqual(deriveToolAnnotations('data_future_writer'), DEFAULT, '未知 data_* 不应被标为只读');
assert.deepEqual(deriveToolAnnotations('totally_unknown_tool'), DEFAULT, '未知工具应走默认分支');

// 7. 回归护栏：allTools 中只有 testrun_alert 属于“无法判断”的默认分支。
//    新增工具若不慎被标成默认分支，这里会直接失败，提醒补覆盖表。
const unresolved = names.filter((name) => classifyToolAnnotations(name) === 'default');
assert.deepEqual(unresolved, ['testrun_alert'], `以下工具落入默认分支，需确认语义: ${JSON.stringify(unresolved)}`);

// 8. 被测工具必须覆盖 manage-server 的 3 个非 allTools 工具（防止管理入口漏测）。
assert.equal(classifyToolAnnotations('select_module'), 'local_read_only');
assert.equal(classifyToolAnnotations('select_api_from_module'), 'local_read_only');
assert.equal(classifyToolAnnotations('gencode_callapi'), 'destructive');

console.log(`Tool annotations test passed（共 ${names.length} 个工具）`);
