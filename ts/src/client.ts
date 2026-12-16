import axios, { AxiosInstance, AxiosResponse } from 'axios';
import { HttpClientConfig, ApiResponse } from './types.js';
import { QueryCache } from './query-cache.js';

export class LogEaseClient {
    private client: AxiosInstance;
    private username?: string;
    private queryCache: QueryCache;

    constructor(config: HttpClientConfig) {
        this.client = axios.create({
            baseURL: config.baseURL,
            headers: config.headers,
            // 不传时交给 axios 默认 Agent（默认会校验证书）；
            // 不能在这里兜底成 rejectUnauthorized:false，否则会绕过 TLS 配置。
            httpsAgent: config.httpsAgent,
            timeout: config.timeoutMs
        });
        this.username = config.username;
        this.queryCache = config.queryCache || new QueryCache();
    }

    private hasHeader(headers: Record<string, any> | undefined, name: string): boolean {
        if (!headers) {
            return false;
        }
        const target = name.toLowerCase();
        return Object.keys(headers).some((key) => key.toLowerCase() === target);
    }

    private withDefaultHeaders(
        options: any,
        defaults: Record<string, string>
    ): any {
        const nextOptions = options ? { ...options } : {};
        const nextHeaders = { ...(nextOptions.headers || {}) };

        for (const [name, value] of Object.entries(defaults)) {
            if (!this.hasHeader(nextHeaders, name)) {
                nextHeaders[name] = value;
            }
        }

        nextOptions.headers = nextHeaders;
        return nextOptions;
    }

    private mergeUsernameIntoParams(params?: Record<string, any>): Record<string, any> {
        const merged = { ...(params || {}) };
        if (this.username && !merged.username) {
            merged.username = this.username;
        }
        return merged;
    }

    private buildTransportError<T>(error: any): ApiResponse<T> {
        const baseMessage = error?.message || '未知网络错误';
        const errorCode = error?.code || '';

        if (baseMessage.includes('socket hang up') || errorCode === 'ECONNRESET') {
            return {
                status: error.response?.status || 502,
                error: baseMessage,
                error_code: 'UPSTREAM_CONNECTION_RESET',
                suggestion: '与上游服务的连接被直接断开。请优先检查 LOGEASE_BASE_URL 的协议、地址和端口是否正确，并确认目标服务是否真的在该地址提供 HTTP API。',
                retryable: true,
                details: error.response?.data,
                message: `请求失败: ${baseMessage}`
            };
        }

        if (errorCode === 'ECONNREFUSED') {
            return {
                status: 502,
                error: baseMessage,
                error_code: 'UPSTREAM_CONNECTION_REFUSED',
                suggestion: '目标地址拒绝连接。请确认日志易服务是否已启动，以及端口是否正确开放。',
                retryable: true,
                details: error.response?.data,
                message: `请求失败: ${baseMessage}`
            };
        }

        if (errorCode === 'ETIMEDOUT' || baseMessage.includes('timeout')) {
            return {
                status: 504,
                error: baseMessage,
                error_code: 'UPSTREAM_TIMEOUT',
                suggestion: '请求上游超时。请先缩小 time_range（绝对时间用 yyyy-MM-dd:HH:mm:ss，日期与时间用冒号分隔）或 limit；如果最小请求也超时，请检查网络或服务负载。',
                retryable: true,
                details: error.response?.data,
                message: `请求失败: ${baseMessage}`
            };
        }

        return {
            status: error.response?.status || 500,
            error: baseMessage,
            error_code: 'UPSTREAM_REQUEST_FAILED',
            suggestion: '请检查上游服务地址、认证信息和请求参数；如问题持续，请先用最小请求验证连通性。',
            retryable: true,
            details: error.response?.data,
            message: `请求失败: ${baseMessage}`
        };
    }

    /**
     * 解析上游身份标识，用于隔离查询缓存。
     * axios 把 create 时传入的自定义 header 放在 defaults.headers 顶层，
     * 只有 axios 内置的默认 header 才在 defaults.headers.common 中，
     * 因此两处都要查。
     */
    private resolveCacheAuthorization(): string | undefined {
        const defaults = (this.client.defaults.headers || {}) as Record<string, any>;
        const common = (defaults.common || {}) as Record<string, any>;
        const found = Object.entries({ ...common, ...defaults })
            .find(([name, value]) => name.toLowerCase() === 'authorization' && typeof value === 'string');
        return found?.[1] as string | undefined;
    }

    /**
     * 执行GET请求
     */
    async get<T>(path: string, params?: Record<string, any>, options?: any): Promise<ApiResponse<T>> {
        const mergedParams = this.mergeUsernameIntoParams(params);
        // Cache entries must be isolated by the effective upstream identity. In HTTP
        // mode username is often unset while Authorization is still present.
        const authorization = this.resolveCacheAuthorization();
        return this.queryCache.getOrFetch(
            { method: 'GET', path, params: mergedParams, username: this.username, authorization },
            async () => {
              try {
            const response: AxiosResponse<T> = await this.client.get(
                path,
                {
                    params: mergedParams,
                    ...this.withDefaultHeaders(options, { Accept: 'application/json' })
                }
            );
            return {
                status: response.status,
                data: response.data,
                message: '请求成功'
            };
              } catch (error: any) {
            return this.buildTransportError<T>(error);
              }
            },
            this.queryCache.ttlForPath(path, mergedParams)
        );
    }

    /**
     * 执行POST请求
     */
    async post<T>(path: string, data?: any, params?: Record<string, any>, options?: any): Promise<ApiResponse<T>> {
        try {
            const response: AxiosResponse<T> = await this.client.post(
                path,
                data,
                {
                    params: this.mergeUsernameIntoParams(params),
                    ...this.withDefaultHeaders(options, {
                        Accept: 'application/json',
                        'Content-Type': 'application/json;charset=UTF-8'
                    })
                }
            );
            return {
                status: response.status,
                data: response.data,
                message: '请求成功'
            };
        } catch (error: any) {
            return this.buildTransportError<T>(error);
        }
    }

    /**
     * 执行PUT请求
     */
    async put<T>(path: string, data?: any, params?: Record<string, any>, options?: any): Promise<ApiResponse<T>> {
        try {
            const response: AxiosResponse<T> = await this.client.put(
                path,
                data,
                {
                    params: this.mergeUsernameIntoParams(params),
                    ...this.withDefaultHeaders(options, {
                        Accept: 'application/json',
                        'Content-Type': 'application/json;charset=UTF-8'
                    })
                }
            );
            return {
                status: response.status,
                data: response.data,
                message: '请求成功'
            };
        } catch (error: any) {
            return this.buildTransportError<T>(error);
        }
    }

    /**
     * 执行DELETE请求
     */
    async delete<T>(path: string, params?: Record<string, any>): Promise<ApiResponse<T>> {
        try {
            const response: AxiosResponse<T> = await this.client.delete(
                path,
                { params: this.mergeUsernameIntoParams(params), ...this.withDefaultHeaders(undefined, { Accept: 'application/json' }) }
            );
            return {
                status: response.status,
                data: response.data,
                message: '请求成功'
            };
        } catch (error: any) {
            return this.buildTransportError<T>(error);
        }
    }

    /**
     * 轮询请求直到完成或超时
     */
    async pollUntilComplete<T>(
        path: string,
        checkComplete: (response: ApiResponse<T>) => boolean,
        maxRetries: number = 10,
        retryInterval: number = 5000,
        params?: Record<string, any>,
        options?: any
    ): Promise<ApiResponse<T>> {
        let retries = 0;
        
        while (retries < maxRetries) {
            const result = await this.get<T>(path, params, options);
            
            if (checkComplete(result)) {
                return result;
            }
            
            if (result.error) {
                return result;
            }
            
            await new Promise(resolve => setTimeout(resolve, retryInterval));
            retries++;
        }
        
        return {
            error: '轮询超时',
            message: `超过最大重试次数 (${maxRetries})`
        };
    }
}
