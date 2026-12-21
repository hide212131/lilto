import { createLogger, type Logger } from "./logger";
import { CodexAppServerClient } from "./codex-app-server-client";
import { resolveCodexProcessEnvironment } from "./codex-environment";
import { resolvePackagedCodexBinary } from "./app-paths";
import type { CustomProviderSettings, NetworkProxySettings, OAuthProviderId } from "../shared/provider-settings";

const CUSTOM_MODELS_FETCH_TIMEOUT_MS = 10_000;

export type ListedModel = {
  id: string;
  displayName: string;
};

export type ModelCatalogResult =
  | { ok: true; models: ListedModel[] }
  | { ok: false; error: { code: string; message: string } };

const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
const LOCAL_OLLAMA_URLS = new Set(["http://127.0.0.1:11434", "http://localhost:11434"]);

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (!trimmed) {
    return DEFAULT_OPENAI_BASE_URL;
  }
  try {
    const parsed = new URL(trimmed);
    const normalizedPath = parsed.pathname.replace(/\/+$/, "");
    const host = `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}`;
    if (LOCAL_OLLAMA_URLS.has(host) && (normalizedPath === "" || normalizedPath === "/")) {
      parsed.pathname = "/v1";
    }
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return trimmed.replace(/\/$/, "");
  }
}

function normalizeNoProxyEntries(noProxyValue: string): string[] {
  return noProxyValue
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

function getProxyValue(upper: string, lower: string): string {
  return process.env[upper]?.trim() || process.env[lower]?.trim() || "";
}

const INITIAL_PROXY_ENVIRONMENT = {
  httpProxy: getProxyValue("HTTP_PROXY", "http_proxy"),
  httpsProxy: getProxyValue("HTTPS_PROXY", "https_proxy"),
  noProxy: getProxyValue("NO_PROXY", "no_proxy")
};

function getProxyEnvironmentValues(): { httpProxy: string; httpsProxy: string; noProxy: string } {
  const current = {
    httpProxy: getProxyValue("HTTP_PROXY", "http_proxy"),
    httpsProxy: getProxyValue("HTTPS_PROXY", "https_proxy"),
    noProxy: getProxyValue("NO_PROXY", "no_proxy")
  };
  return {
    httpProxy: current.httpProxy || INITIAL_PROXY_ENVIRONMENT.httpProxy,
    httpsProxy: current.httpsProxy || INITIAL_PROXY_ENVIRONMENT.httpsProxy,
    noProxy: current.noProxy || INITIAL_PROXY_ENVIRONMENT.noProxy
  };
}

function withScopedProxyEnvironment(settings: NetworkProxySettings): () => void {
  const source = settings.useProxy
    ? getProxyEnvironmentValues()
    : { httpProxy: "", httpsProxy: "", noProxy: "" };
  const targetEntries: Array<[string, string]> = [
    ["HTTP_PROXY", source.httpProxy],
    ["http_proxy", source.httpProxy],
    ["HTTPS_PROXY", source.httpsProxy],
    ["https_proxy", source.httpsProxy],
    ["NO_PROXY", source.noProxy],
    ["no_proxy", source.noProxy]
  ];
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of targetEntries) {
    previous.set(key, process.env[key]);
    if (value) {
      process.env[key] = value;
    } else {
      delete process.env[key];
    }
  }
  return () => {
    for (const [key, prevValue] of previous.entries()) {
      if (prevValue === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prevValue;
      }
    }
  };
}

function isLocalOllamaUrl(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    return (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") && parsed.port === "11434";
  } catch {
    return false;
  }
}

function toListedModels(models: Array<{ id: string; displayName?: string }>): ListedModel[] {
  return models
    .map((model) => ({ id: model.id, displayName: model.displayName?.trim() || model.id }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

export class ModelCatalogService {
  constructor(
    private readonly options: {
      codexHomeDir: string;
      homeDir?: string;
      codexCommand?: string;
      logger?: Logger;
      fetchImpl?: typeof fetch;
      spawnImpl?: typeof import("node:child_process").spawn;
      customFetchTimeoutMs?: number;
    }
  ) {}

  private get logger(): Logger {
    return this.options.logger ?? createLogger("models");
  }

  /** Serializes models:list calls so a slow request's scoped proxy-env mutation cannot leak into a concurrent one. */
  private _queue: Promise<unknown> = Promise.resolve();
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this._queue.then(task, task);
    this._queue = result.catch(() => {});
    return result;
  }

  async listOauthModels(provider: OAuthProviderId, networkProxy: NetworkProxySettings): Promise<ModelCatalogResult> {
    return this.enqueue(() => this._listOauthModels(provider, networkProxy));
  }

  async listCustomProviderModels(
    provider: Pick<CustomProviderSettings, "baseUrl" | "apiKey">,
    networkProxy: NetworkProxySettings
  ): Promise<ModelCatalogResult> {
    return this.enqueue(() => this._listCustomProviderModels(provider, networkProxy));
  }

  private async _listOauthModels(_provider: OAuthProviderId, networkProxy: NetworkProxySettings): Promise<ModelCatalogResult> {
    const restoreProxyEnv = withScopedProxyEnvironment(networkProxy);
    // In a packaged build, resolve the same bundled codex binary the runtime uses, instead of
    // falling back to a PATH-resolved `codex` that may not exist or may differ in version.
    const packagedCodex = resolvePackagedCodexBinary();
    const invocationEnv = await resolveCodexProcessEnvironment({
      codexHomeDir: this.options.codexHomeDir,
      prependPathEntries: packagedCodex?.extraPath ? [packagedCodex.extraPath] : undefined
    });
    const client = new CodexAppServerClient({
      homeDir: this.options.homeDir,
      codexHomeDir: this.options.codexHomeDir,
      codexCommand: this.options.codexCommand ?? packagedCodex?.command,
      invocationEnv,
      logger: this.logger,
      spawnImpl: this.options.spawnImpl
    });

    try {
      const response = await client.request<{ data?: Array<{ id: string; displayName?: string }> }>("model/list", {
        includeHidden: false
      });
      const data = Array.isArray(response?.data) ? response.data : [];
      return { ok: true, models: toListedModels(data) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error("oauth_models_list_failed", { message });
      return {
        ok: false,
        error: {
          code: "OAUTH_MODELS_FETCH_FAILED",
          message
        }
      };
    } finally {
      restoreProxyEnv();
      client.close();
    }
  }

  private async _listCustomProviderModels(
    provider: Pick<CustomProviderSettings, "baseUrl" | "apiKey">,
    networkProxy: NetworkProxySettings
  ): Promise<ModelCatalogResult> {
    const restoreProxyEnv = withScopedProxyEnvironment(networkProxy);
    const timeoutMs = this.options.customFetchTimeoutMs ?? CUSTOM_MODELS_FETCH_TIMEOUT_MS;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const baseUrl = normalizeBaseUrl(provider.baseUrl);
      const headers: Record<string, string> = {};
      const apiKey = provider.apiKey.trim();
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      } else if (!isLocalOllamaUrl(baseUrl)) {
        return {
          ok: false,
          error: {
            code: "API_KEY_REQUIRED",
            message: "API Key を入力してからモデル一覧を取得してください。"
          }
        };
      }

      const response = await (this.options.fetchImpl ?? fetch)(`${baseUrl}/models`, {
        headers,
        signal: controller.signal
      });
      if (!response.ok) {
        return {
          ok: false,
          error: {
            code: "CUSTOM_MODELS_FETCH_FAILED",
            message: `モデル一覧の取得に失敗しました: ${response.status} ${response.statusText}`
          }
        };
      }
      const body = await response.json() as { data?: Array<{ id?: string }> };
      const models = Array.isArray(body.data)
        ? body.data
          .filter((item): item is { id: string } => typeof item?.id === "string" && item.id.trim().length > 0)
          .map((item) => ({ id: item.id, displayName: item.id }))
        : [];
      return { ok: true, models: toListedModels(models) };
    } catch (error) {
      const isTimeout = error instanceof Error && error.name === "AbortError";
      const message = isTimeout
        ? `モデル一覧の取得がタイムアウトしました（${timeoutMs / 1000}秒）`
        : error instanceof Error ? error.message : String(error);
      this.logger.error("custom_models_list_failed", { message });
      return {
        ok: false,
        error: {
          code: "CUSTOM_MODELS_FETCH_FAILED",
          message
        }
      };
    } finally {
      clearTimeout(timeout);
      restoreProxyEnv();
    }
  }
}
