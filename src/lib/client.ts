import * as http from 'node:http';
import * as https from 'node:https';

/** A request that Grocy answered with an error or did not answer at all. */
export class GrocyError extends Error {
    /** HTTP status, undefined if there was no answer */
    public readonly status: number | undefined;

    public constructor(message: string, status?: number) {
        super(message);
        this.name = 'GrocyError';
        this.status = status;
    }

    /** Grocy answered and refused the request: the connection itself works. */
    public get isRejected(): boolean {
        return this.status === 400;
    }
}

export interface ClientOptions {
    url: string;
    apiKey: string;
    /** Accept self-signed certificates */
    ignoreCertificate?: boolean;
    timeoutMs?: number;
}

/**
 * Converts the address entered by the user into the base URL of the API.
 *
 * @param input Address of Grocy, e.g. `192.168.1.5:9283`, `https://home.example/grocy/` or the address of the API itself
 */
export function apiUrl(input: string): string {
    let text = (input || '').trim();
    if (!text) {
        throw new GrocyError('No address of Grocy configured');
    }
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
        text = `http://${text}`;
    }
    let url: URL;
    try {
        url = new URL(text);
    } catch {
        throw new GrocyError(`Invalid address of Grocy: ${input}`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new GrocyError(`Invalid address of Grocy: only http and https are supported, not ${url.protocol}`);
    }
    const path = url.pathname.replace(/\/+$/, '').replace(/\/api$/, '');
    return `${url.protocol}//${url.host}${path}/api`;
}

/** Small client for the REST API of Grocy. */
export class GrocyClient {
    private readonly base: string;
    private readonly options: ClientOptions;
    private readonly pending = new Set<http.ClientRequest>();
    private closed = false;

    public constructor(options: ClientOptions) {
        this.base = apiUrl(options.url);
        this.options = options;
    }

    public get<T>(path: string): Promise<T> {
        return this.request<T>('GET', path);
    }

    public post<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
        return this.request<T>('POST', path, body);
    }

    /** Aborts all running requests, new ones are refused. */
    public close(): void {
        this.closed = true;
        for (const request of this.pending) {
            request.destroy(new Error('stopped'));
        }
        this.pending.clear();
    }

    private request<T>(method: string, path: string, body?: Record<string, unknown>): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            if (this.closed) {
                reject(new GrocyError('stopped'));
                return;
            }
            const url = `${this.base}${path}`;
            const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
            const timeoutMs = this.options.timeoutMs ?? 20_000;
            const requestOptions: https.RequestOptions = {
                method,
                // a deadline for the whole answer, not only for a silent connection
                signal: AbortSignal.timeout(timeoutMs),
                headers: {
                    Accept: 'application/json',
                    'GROCY-API-KEY': this.options.apiKey,
                    ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
                },
            };
            const request = url.startsWith('https:')
                ? https.request(url, { ...requestOptions, rejectUnauthorized: !this.options.ignoreCertificate })
                : http.request(url, requestOptions);
            const fail = (e: Error): void => {
                this.pending.delete(request);
                reject(new GrocyError(describe(e, timeoutMs)));
            };
            request.on('error', fail);
            request.on('response', response => {
                const chunks: Buffer[] = [];
                response.on('data', (chunk: Buffer) => chunks.push(chunk));
                response.on('error', fail);
                response.on('end', () => {
                    this.pending.delete(request);
                    try {
                        resolve(parseResponse(response, Buffer.concat(chunks).toString('utf8')) as T);
                    } catch (e) {
                        reject(e instanceof Error ? e : new Error(String(e)));
                    }
                });
            });
            this.pending.add(request);
            request.end(payload);
        });
    }
}

function describe(e: Error & { code?: string }, timeoutMs: number): string {
    if (e.name === 'AbortError' || e.name === 'TimeoutError') {
        return `No answer within ${Math.round(timeoutMs / 1000)} seconds`;
    }
    // with several addresses of a host (IPv4 and IPv6) Node.js reports an AggregateError without a message
    return e.message || e.code || 'Connection failed';
}

function parseResponse(response: http.IncomingMessage, text: string): unknown {
    const status = response.statusCode ?? 0;
    if (status === 401) {
        throw new GrocyError('The API key is not valid', status);
    }
    if (status >= 300 && status < 400) {
        // not followed on purpose: the API key must not go to another address
        throw new GrocyError(`Redirected to ${response.headers.location ?? 'another address'}`, status);
    }
    let data: unknown = null;
    let isJson = true;
    if (text) {
        try {
            data = JSON.parse(text);
        } catch {
            isJson = false;
        }
    }
    if (status < 200 || status >= 300) {
        const message = (data as { error_message?: string } | null)?.error_message;
        throw new GrocyError(message || `HTTP status ${status}`, status);
    }
    if (!isJson) {
        throw new GrocyError('The answer is not from the API of Grocy, check the address', status);
    }
    return data;
}
