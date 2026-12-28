import https from 'https';
import dotenv from 'dotenv';
import type { HttpClientConfig } from './types.js';
import { AuthContext, buildAuthContextFromEnv } from './auth-context.js';
import type { FixedWindowRateLimiter } from './rate-limiting.js';
import type { GuardrailConfig } from './spl-guardrails.js';
import type { UsageLogConfig, UsageLogger, UsageLogRotateInterval } from './usage-log.js';
import { QueryCache } from './query-cache.js';

dotenv.config({ path: ['.env.local', '.env'] });

export interface RuntimeConfig {
    logeaseBaseURL: string;
    logeaseUsername?: string;
    rejectUnauthorized: boolean;
    httpHost: string;
    httpPort: number;
    httpBasePath: string;
    // OAuth2 / 统一 SSO（可选，默认关闭）
    oauthEnable: boolean;
    oauthIssuer?: string;
    oauthClientId?: string;
    oauthClientSecret?: string;
    oauthIntrospectEndpoint?: string;
    oauthTokenEndpoint?: string;
    oauthTokenExchangeAudience?: string;
    oauthSkipExchange: boolean;
    oauthJwtRefreshAheadSeconds: number;
    // 日志易 JWT 登录端点配置
    logeaseLoginEndpoint?: string;
    logeaseLoginTokenField?: string;
    rateLimitGlobalPerMinute?: number;
    rateLimitPerTool: Record<string, number>;
    usageLog: UsageLogConfig;
    guardrails: GuardrailConfig;
    /**
     * 上游 HTTP 请求 / 工具执行的兜底超时（秒）。
     * 与护栏完全解耦：即使护栏关闭也必须生效，避免工具调用永久挂起。
     * 环境变量 UPSTREAM_TIMEOUT_SECONDS，默认 30，与 Python 端保持一致。
     */
    upstreamTimeoutSeconds: number;
    /**
     * HTTP 网关单次请求体上限（字节），与 Python 端 mcp_http_max_body_bytes 保持一致。
     * 环境变量 MCP_HTTP_MAX_BODY_BYTES，默认 4MB。
     */
    httpMaxBodyBytes: number;
    /**
     * HTTP session 空闲回收 TTL（秒）与全局数量上限，与 Python 端保持一致。
     * 环境变量 MCP_HTTP_SESSION_IDLE_TTL_SECONDS（默认 1800）/ MCP_HTTP_SESSION_MAX_COUNT（默认 256）。
     */
    sessionIdleTtlSeconds: number;
    sessionMaxCount: number;
}

export const DEFAULT_UPSTREAM_TIMEOUT_SECONDS = 30;
export const DEFAULT_HTTP_MAX_BODY_BYTES = 4 * 1024 * 1024;
export const DEFAULT_SESSION_IDLE_TTL_SECONDS = 1800;
export const DEFAULT_SESSION_MAX_COUNT = 256;

const DEFAULT_GUARDRAIL_DENY_COMMANDS = [
    'collect', 'delete', 'dump', 'mcollect', 'fit', 'outputlookup', 'download', 'save',
    'dbinspect', 'dbxoutput', 'entitymerge', 'ingestpreview', 'lookup2', 'metadata', 'walklex',
    'fromes', 'fromkafkapy', 'rest', 'dbxlookup',
    'dbxquery', 'dbxexec', 'ldapsearch', 'ldapfilter', 'ldapgroup', 'ldapfetch', 'history'
];

export interface RequestMeta {
    source: 'stdio' | 'http';
    path?: string;
    clientAddress?: string;
    routeName?: string;
    serverName?: string;
    sessionId?: string;
}

export interface ServerContext {
    runtimeConfig: RuntimeConfig;
    authContext: AuthContext;
    requestMeta: RequestMeta;
    rateLimiter?: FixedWindowRateLimiter;
    usageLogger?: UsageLogger;
    queryCache?: QueryCache;
}

function parseBooleanEnv(rawValue: string | undefined, defaultValue: boolean): boolean {
    if (typeof rawValue === 'undefined') {
        return defaultValue;
    }

    return rawValue === 'true';
}

function normalizeBasePath(rawPath: string | undefined): string {
    const pathValue = (rawPath || '/mcp').trim();
    if (!pathValue || pathValue === '/') {
        return '/mcp';
    }

    return pathValue.startsWith('/') ? pathValue.replace(/\/+$/, '') : `/${pathValue.replace(/\/+$/, '')}`;
}

function parseOptionalPositiveInteger(rawValue: string | undefined, variableName: string): number | undefined {
    if (typeof rawValue === 'undefined' || rawValue.trim() === '') {
        return undefined;
    }
    const parsed = Number(rawValue);
    if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new Error(`${variableName} 必须是正整数`);
    }
    return parsed;
}

function parseIntegerEnv(rawValue: string | undefined, defaultValue: number, variableName: string): number {
    if (typeof rawValue === 'undefined' || rawValue.trim() === '') {
        return defaultValue;
    }
    const parsed = Number(rawValue);
    if (!Number.isInteger(parsed)) {
        throw new Error(`${variableName} 必须是整数`);
    }
    return parsed;
}

function parsePositiveNumberEnv(rawValue: string | undefined, defaultValue: number, variableName: string): number {
    if (typeof rawValue === 'undefined' || rawValue.trim() === '') {
        return defaultValue;
    }
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`${variableName} 必须是大于 0 的数字`);
    }
    return parsed;
}

function parsePositiveIntegerEnv(rawValue: string | undefined, defaultValue: number, variableName: string): number {
    const parsed = parseIntegerEnv(rawValue, defaultValue, variableName);
    if (parsed <= 0) {
        throw new Error(`${variableName} 必须是正整数`);
    }
    return parsed;
}

function parseUsageLogConfig(env: NodeJS.ProcessEnv): UsageLogConfig {
    const namePrefix = (env.RIZHIYI_LOG_NAME_PREFIX || 'mcp-server').trim();
    if (!namePrefix || namePrefix.includes('/') || namePrefix.includes('\\')) {
        throw new Error('RIZHIYI_LOG_NAME_PREFIX 必须是非空文件名前缀，且不能包含路径分隔符');
    }

    const rotateInterval = (env.RIZHIYI_LOG_ROTATE_INTERVAL || '1d').trim() as UsageLogRotateInterval;
    if (!['1d', '1h'].includes(rotateInterval)) {
        throw new Error('RIZHIYI_LOG_ROTATE_INTERVAL 仅支持 1d 或 1h');
    }

    const keepFiles = parseIntegerEnv(env.RIZHIYI_LOG_KEEP_FILES, 7, 'RIZHIYI_LOG_KEEP_FILES');
    if (keepFiles <= 0) {
        throw new Error('RIZHIYI_LOG_KEEP_FILES 必须是正整数');
    }

    return {
        directory: env.RIZHIYI_LOG_DIR?.trim() || './logs',
        namePrefix,
        rotateBytes: parseIntegerEnv(env.RIZHIYI_LOG_ROTATE_BYTES, 10 * 1024 * 1024, 'RIZHIYI_LOG_ROTATE_BYTES'),
        rotateInterval,
        keepFiles
    };
}

function parsePerToolRateLimits(rawValue: string | undefined): Record<string, number> {
    if (typeof rawValue === 'undefined' || rawValue.trim() === '') {
        return {};
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(rawValue);
    } catch (error: any) {
        throw new Error(`MCP_RATE_LIMIT_PER_TOOL 必须是合法 JSON 对象: ${error?.message || error}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('MCP_RATE_LIMIT_PER_TOOL 必须是 JSON 对象');
    }

    return Object.fromEntries(Object.entries(parsed).map(([rawKey, rawLimit]) => {
        const key = rawKey.trim();
        if (!key) {
            throw new Error('MCP_RATE_LIMIT_PER_TOOL 的工具键不能为空');
        }
        if (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit <= 0) {
            throw new Error(`MCP_RATE_LIMIT_PER_TOOL 中 ${key} 的值必须是正整数`);
        }
        return [key, rawLimit];
    }));
}

function parseJsonEnv(rawValue: string | undefined, variableName: string, fallback: unknown): unknown {
    if (typeof rawValue === 'undefined' || rawValue.trim() === '') return fallback;
    try {
        return JSON.parse(rawValue);
    } catch (error: any) {
        throw new Error(`${variableName} 必须是合法 JSON: ${error?.message || error}`);
    }
}

function parseStringArrayEnv(rawValue: string | undefined, variableName: string, fallback: string[]): string[] {
    const parsed = parseJsonEnv(rawValue, variableName, fallback);
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) {
        throw new Error(`${variableName} 必须是 JSON 字符串数组`);
    }
    return [...new Set(parsed.map((item) => item.trim().toLowerCase()).filter(Boolean))];
}

function parseScoreMapEnv(rawValue: string | undefined): Record<string, number> {
    const parsed = parseJsonEnv(rawValue, 'MCP_GUARDRAIL_RISK_RULE_OVERRIDES', {});
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('MCP_GUARDRAIL_RISK_RULE_OVERRIDES 必须是 JSON 对象');
    }
    return Object.fromEntries(Object.entries(parsed).map(([rawName, rawScore]) => {
        const name = rawName.trim().toLowerCase();
        if (!name || typeof rawScore !== 'number' || !Number.isInteger(rawScore) || rawScore < 0) {
            throw new Error(`MCP_GUARDRAIL_RISK_RULE_OVERRIDES 中 ${rawName} 必须是非负整数`);
        }
        return [name, rawScore];
    }));
}

function parseRiskThreshold(rawValue: string | undefined, fallback: number, variableName: string): number {
    const value = parseIntegerEnv(rawValue, fallback, variableName);
    if (value < 0 || value > 100) throw new Error(`${variableName} 必须在 0 到 100 之间`);
    return value;
}

function parseGuardrailConfig(env: NodeJS.ProcessEnv): GuardrailConfig {
    const mode = (env.MCP_GUARDRAIL_ENFORCE_MODE || 'audit').trim().toLowerCase();
    if (mode !== 'audit' && mode !== 'enforce') {
        throw new Error('MCP_GUARDRAIL_ENFORCE_MODE 仅支持 audit 或 enforce');
    }
    const masks = parseStringArrayEnv(
        env.MCP_GUARDRAIL_SANITIZE_MASKS,
        'MCP_GUARDRAIL_SANITIZE_MASKS',
        ['credit_card', 'ssn']
    );
    const unknownMasks = masks.filter((item) => !['credit_card', 'ssn'].includes(item));
    if (unknownMasks.length) throw new Error(`不支持的脱敏器: ${unknownMasks.join(', ')}`);

    const customRaw = parseJsonEnv(env.MCP_GUARDRAIL_SANITIZE_CUSTOM_PATTERNS, 'MCP_GUARDRAIL_SANITIZE_CUSTOM_PATTERNS', []);
    if (!Array.isArray(customRaw)) throw new Error('MCP_GUARDRAIL_SANITIZE_CUSTOM_PATTERNS 必须是 JSON 数组');
    const customPatterns = customRaw.map((item: any, index) => {
        if (!item || typeof item !== 'object' || typeof item.pattern !== 'string' || !item.pattern) {
            throw new Error(`MCP_GUARDRAIL_SANITIZE_CUSTOM_PATTERNS 第 ${index + 1} 项缺少 pattern`);
        }
        try {
            return { pattern: new RegExp(item.pattern, 'g'), replacement: String(item.replacement ?? '') };
        } catch (error: any) {
            throw new Error(`无效的自定义脱敏正则 ${item.pattern}: ${error?.message || error}`);
        }
    });

    const execTimeoutSeconds = parseIntegerEnv(
        env.MCP_GUARDRAIL_EXEC_TIMEOUT_SECONDS,
        60,
        'MCP_GUARDRAIL_EXEC_TIMEOUT_SECONDS'
    );
    const maxEvents = parseIntegerEnv(env.MCP_GUARDRAIL_MAX_EVENTS, 1000, 'MCP_GUARDRAIL_MAX_EVENTS');
    if (execTimeoutSeconds <= 0 || maxEvents <= 0) {
        throw new Error('MCP_GUARDRAIL_EXEC_TIMEOUT_SECONDS 和 MCP_GUARDRAIL_MAX_EVENTS 必须是正整数');
    }
    const safeTimerange = (env.MCP_GUARDRAIL_SAFE_TIMERANGE || '24h').trim().toLowerCase();
    if (!safeTimerange) throw new Error('MCP_GUARDRAIL_SAFE_TIMERANGE 不能为空');

    return {
        enabled: parseBooleanEnv(env.MCP_GUARDRAILS_ENABLED, false),
        mode,
        denyCommands: new Set(parseStringArrayEnv(
            env.MCP_GUARDRAIL_DENY_COMMANDS,
            'MCP_GUARDRAIL_DENY_COMMANDS',
            DEFAULT_GUARDRAIL_DENY_COMMANDS
        )),
        alertThreshold: parseRiskThreshold(env.MCP_GUARDRAIL_RISK_ALERT_THRESHOLD, 50, 'MCP_GUARDRAIL_RISK_ALERT_THRESHOLD'),
        rejectThreshold: parseRiskThreshold(env.MCP_GUARDRAIL_RISK_REJECT_THRESHOLD, 100, 'MCP_GUARDRAIL_RISK_REJECT_THRESHOLD'),
        ruleOverrides: parseScoreMapEnv(env.MCP_GUARDRAIL_RISK_RULE_OVERRIDES),
        safeTimerange,
        execTimeoutSeconds,
        maxEvents,
        sanitizeEnabled: parseBooleanEnv(env.MCP_GUARDRAIL_SANITIZE_ENABLED, true),
        sanitizeMasks: new Set(masks),
        sanitizeCustomPatterns: customPatterns
    };
}

export function getRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
    const logeaseBaseURL = env.LOGEASE_BASE_URL ?? 'https://127.0.0.1:8090';
    const logeaseUsername = env.LOGEASE_USERNAME;
    const rejectUnauthorized = parseBooleanEnv(env.LOGEASE_TLS_REJECT_UNAUTHORIZED, false);
    const httpHost = env.MCP_HTTP_HOST || '0.0.0.0';
    const httpPort = Number(env.MCP_HTTP_PORT || 3000);
    const httpBasePath = normalizeBasePath(env.MCP_HTTP_BASE_PATH);
    const rateLimitGlobalPerMinute = parseOptionalPositiveInteger(
        env.MCP_RATE_LIMIT_GLOBAL_PER_MINUTE,
        'MCP_RATE_LIMIT_GLOBAL_PER_MINUTE'
    );
    const rateLimitPerTool = parsePerToolRateLimits(env.MCP_RATE_LIMIT_PER_TOOL);
    const usageLog = parseUsageLogConfig(env);
    const guardrails = parseGuardrailConfig(env);
    const upstreamTimeoutSeconds = parsePositiveNumberEnv(
        env.UPSTREAM_TIMEOUT_SECONDS,
        DEFAULT_UPSTREAM_TIMEOUT_SECONDS,
        'UPSTREAM_TIMEOUT_SECONDS'
    );
    const httpMaxBodyBytes = parsePositiveIntegerEnv(
        env.MCP_HTTP_MAX_BODY_BYTES,
        DEFAULT_HTTP_MAX_BODY_BYTES,
        'MCP_HTTP_MAX_BODY_BYTES'
    );
    const sessionIdleTtlSeconds = parsePositiveIntegerEnv(
        env.MCP_HTTP_SESSION_IDLE_TTL_SECONDS,
        DEFAULT_SESSION_IDLE_TTL_SECONDS,
        'MCP_HTTP_SESSION_IDLE_TTL_SECONDS'
    );
    const sessionMaxCount = parsePositiveIntegerEnv(
        env.MCP_HTTP_SESSION_MAX_COUNT,
        DEFAULT_SESSION_MAX_COUNT,
        'MCP_HTTP_SESSION_MAX_COUNT'
    );

    // OAuth2 / 统一 SSO
    const oauthEnable = parseBooleanEnv(env.OAUTH_ENABLE, false);
    const oauthIssuer = env.OAUTH_ISSUER;
    const oauthClientId = env.OAUTH_CLIENT_ID;
    const oauthClientSecret = env.OAUTH_CLIENT_SECRET;
    const oauthIntrospectEndpoint = env.OAUTH_INTROSPECT_ENDPOINT;
    const oauthTokenEndpoint = env.OAUTH_TOKEN_ENDPOINT;
    const oauthTokenExchangeAudience = env.OAUTH_TOKEN_EXCHANGE_AUDIENCE;
    const oauthSkipExchange = parseBooleanEnv(env.OAUTH_SKIP_EXCHANGE, false);
    const oauthJwtRefreshAheadSeconds = Number(env.OAUTH_JWT_REFRESH_AHEAD_SECONDS || 60);

    const logeaseLoginEndpoint = env.LOGEASE_LOGIN_ENDPOINT;
    const logeaseLoginTokenField = env.LOGEASE_LOGIN_TOKEN_FIELD || 'token';

    if (!env.LOGEASE_BASE_URL) {
        console.warn('LOGEASE_BASE_URL 未设置，默认使用 https://127.0.0.1:8090');
    }

    if (oauthEnable && (!oauthIssuer || !oauthClientId || !oauthClientSecret)) {
        console.warn(
            'OAUTH_ENABLE=true 但 OAUTH_ISSUER / OAUTH_CLIENT_ID / OAUTH_CLIENT_SECRET 未完整配置，OAuth 链路可能失败。',
        );
    }

    return {
        logeaseBaseURL,
        logeaseUsername,
        rejectUnauthorized,
        httpHost,
        httpPort: Number.isFinite(httpPort) ? httpPort : 3000,
        httpBasePath,
        oauthEnable,
        oauthIssuer,
        oauthClientId,
        oauthClientSecret,
        oauthIntrospectEndpoint,
        oauthTokenEndpoint,
        oauthTokenExchangeAudience,
        oauthSkipExchange,
        oauthJwtRefreshAheadSeconds: Number.isFinite(oauthJwtRefreshAheadSeconds) ? oauthJwtRefreshAheadSeconds : 60,
        logeaseLoginEndpoint,
        logeaseLoginTokenField,
        rateLimitGlobalPerMinute,
        rateLimitPerTool,
        usageLog,
        guardrails,
        upstreamTimeoutSeconds,
        httpMaxBodyBytes,
        sessionIdleTtlSeconds,
        sessionMaxCount
    };
}

/**
 * 进程级共享的 https Agent，按 rejectUnauthorized 值缓存。
 *
 * 之前每次 `createHttpClientConfig` 都会新建一个 Agent：HTTP 网关下每个 MCP
 * session 各持一份连接池，跨 session 无法复用连接。改成按配置缓存后，同类
 * 配置共用同一个连接池。
 *
 * 另外必须显式打开 keepAlive：Node 里手工 `new https.Agent()` 的 keepAlive
 * 默认为 false，即便 Agent 被复用，每个请求仍会重新做 TCP + TLS 握手。
 *
 * 注意：`rejectUnauthorized` 由环境变量 LOGEASE_TLS_REJECT_UNAUTHORIZED 控制，
 * 默认值保持 false（兼容日志易内部自签证书），不在这里改变默认行为。
 */
const sharedHttpsAgents = new Map<boolean, https.Agent>();
let agentExitHookRegistered = false;

function ensureAgentExitHook(): void {
    if (agentExitHookRegistered) {
        return;
    }
    agentExitHookRegistered = true;
    // 'exit' 回调必须是同步的；agent.destroy() 同步关闭空闲 socket。
    process.once('exit', destroySharedHttpsAgents);
}

export function createHttpsAgent(runtimeConfig: RuntimeConfig): https.Agent {
    const { rejectUnauthorized } = runtimeConfig;
    const cached = sharedHttpsAgents.get(rejectUnauthorized);
    if (cached) {
        return cached;
    }

    const agent = new https.Agent({
        keepAlive: true,
        rejectUnauthorized
    });
    sharedHttpsAgents.set(rejectUnauthorized, agent);
    ensureAgentExitHook();
    return agent;
}

/** 关闭并清理进程级共享 Agent（进程退出与测试使用）。 */
export function destroySharedHttpsAgents(): void {
    for (const agent of sharedHttpsAgents.values()) {
        agent.destroy();
    }
    sharedHttpsAgents.clear();
}

export function createHttpClientConfig(context: ServerContext): HttpClientConfig {
    return {
        baseURL: context.runtimeConfig.logeaseBaseURL,
        headers: context.authContext.headers,
        httpsAgent: createHttpsAgent(context.runtimeConfig),
        username: context.authContext.username,
        // 上游请求超时与护栏解耦：无论护栏是否开启都无条件生效，避免请求永久挂起。
        timeoutMs: context.runtimeConfig.upstreamTimeoutSeconds * 1000,
        queryCache: context.queryCache
    };
}

export function createServerContextForStdio(
    env: NodeJS.ProcessEnv = process.env,
    routeName?: string
): ServerContext {
    const runtimeConfig = getRuntimeConfig(env);
    const authContext = buildAuthContextFromEnv(env);

    if (!authContext.authorization) {
        console.warn('未检测到认证信息（LOGEASE_AUTH_HEADER 或 LOGEASE_API_KEY），与服务交互可能失败');
    }

    return {
        runtimeConfig,
        authContext,
        requestMeta: {
            source: 'stdio',
            ...(routeName ? { routeName, serverName: routeName } : {})
        },
        queryCache: new QueryCache()
    };
}
