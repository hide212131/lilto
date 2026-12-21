const test = require("node:test");
const { mock } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { createProxyFixture } = require("../scripts/e2e-proxy-fixture");

const { AgentRuntime, createCodexThreadFromSdk, createCodexThreadFromAppServer } = require("../dist/main/agent-sdk.js");
const { CodexAppServerClient } = require("../dist/main/codex-app-server-client.js");
const {
  mergePathValues,
  mergeWindowsEnvironment,
  resolveCodexProcessEnvironment,
  resetWindowsPersistentEnvironmentCacheForTest
} = require("../dist/main/codex-environment.js");

const TEST_OAUTH_MODEL_ID = "model-oauth-alpha";
const TEST_CUSTOM_MODEL_ID = "model-custom-alpha";
const TEST_LEGACY_MODEL_ID = "legacy-model-alpha";

function createProviderSettings(overrides = {}) {
  return {
    activeProvider: "oauth",
    oauthProvider: "openai-codex",
    oauthModelId: TEST_OAUTH_MODEL_ID,
    customProvider: {
      name: "OpenAI API Key",
      baseUrl: "",
      apiKey: "",
      modelId: TEST_CUSTOM_MODEL_ID
    },
    networkProxy: {
      useProxy: false
    },
    windowsSandbox: {
      mode: "off",
      privateDesktop: true
    },
    chatSettings: {
      enterToSend: false,
      globalShortcut: "CommandOrControl+L"
    },
    updatedAt: Date.now(),
    ...overrides
  };
}

function createAuthService(phase = "authenticated") {
  return {
    getState() {
      return { phase, provider: "openai-codex" };
    },
    async getApiKey() {
      return null;
    }
  };
}

test("Codex SDK env keeps HOME and USERPROFILE while setting CODEX_HOME", { concurrency: false }, async () => {
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  process.env.HOME = "/users/real-home";
  process.env.USERPROFILE = "C:\\Users\\Real";
  try {
    const env = await resolveCodexProcessEnvironment({
      platform: "win32",
      processEnv: process.env,
      codexHomeDir: "C:\\Users\\hide\\AppData\\Local\\Lilt-o\\codex",
      readWindowsPersistentEnvironment: async () => ({})
    });

    assert.equal(env.HOME, "/users/real-home");
    assert.equal(env.USERPROFILE, "C:\\Users\\Real");
    assert.equal(env.CODEX_HOME, "C:\\Users\\hide\\AppData\\Local\\Lilt-o\\codex");
  } finally {
    if (previousHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = previousHome;
    }
    if (previousUserProfile === undefined) {
      delete process.env.USERPROFILE;
    } else {
      process.env.USERPROFILE = previousUserProfile;
    }
  }
});

test("Windows env merge keeps current PATH first and appends only missing persistent entries", () => {
  const merged = mergeWindowsEnvironment(
    {
      PATH: "C:\\app\\bin;C:\\Windows\\System32",
      TEMP: "C:\\app\\temp"
    },
    {
      Path: "C:\\Users\\hide\\bin;C:\\Windows\\System32",
      PATHEXT: ".EXE;.CMD",
      ComSpec: "C:\\Windows\\System32\\cmd.exe"
    }
  );

  assert.equal(merged.PATH, "C:\\app\\bin;C:\\Windows\\System32;C:\\Users\\hide\\bin");
  assert.equal(merged.TEMP, "C:\\app\\temp");
  assert.equal(merged.PATHEXT, ".EXE;.CMD");
  assert.equal(merged.ComSpec, "C:\\Windows\\System32\\cmd.exe");
});

test("mergePathValues removes duplicate Windows PATH entries case-insensitively", () => {
  assert.equal(
    mergePathValues("C:\\Tools;C:\\Windows\\System32", "c:\\tools;C:\\Users\\hide\\bin", "win32"),
    "C:\\Tools;C:\\Windows\\System32;C:\\Users\\hide\\bin"
  );
});

test("Windows persistent env lookup failure falls back to process env", { concurrency: false }, async () => {
  resetWindowsPersistentEnvironmentCacheForTest();
  const errors = [];
  const env = await resolveCodexProcessEnvironment({
    platform: "win32",
    processEnv: {
      HOME: "/users/real-home",
      PATH: "C:\\app\\bin"
    },
    codexHomeDir: "C:\\Users\\hide\\AppData\\Local\\Lilt-o\\codex",
    appendPathEntries: ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0"],
    readWindowsPersistentEnvironment: async () => {
      throw new Error("registry unavailable");
    },
    logger: {
      error(eventName, payload) {
        errors.push({ eventName, payload });
      }
    }
  });

  assert.equal(env.HOME, "/users/real-home");
  assert.equal(env.CODEX_HOME, "C:\\Users\\hide\\AppData\\Local\\Lilt-o\\codex");
  assert.equal(env.PATH, "C:\\app\\bin;C:\\Windows\\System32\\WindowsPowerShell\\v1.0");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].eventName, "codex_env_windows_fallback");
});

test("createCodexThreadFromSdk passes normalized env into new Codex", async () => {
  const captured = { env: null, startOptions: null };
  await createCodexThreadFromSdk(
    {
      apiKey: "sk-test",
      model: { id: TEST_CUSTOM_MODEL_ID, baseUrl: "https://example.com/v1" },
      cwd: "C:\\workspace",
      codexHomeDir: "C:\\Users\\hide\\AppData\\Local\\Lilt-o\\codex"
    },
    {
      resolveEnvironment: async () => ({
        PATH: "C:\\normalized\\bin",
        CODEX_HOME: "C:\\Users\\hide\\AppData\\Local\\Lilt-o\\codex",
        CUSTOM_FLAG: "1"
      }),
      createCodex: (options) => {
        captured.env = options.env;
        return {
          startThread(threadOptions) {
            captured.startOptions = threadOptions;
            return { id: null };
          },
          resumeThread() {
            throw new Error("should not resume");
          }
        };
      }
    }
  );

  assert.deepEqual(captured.env, {
    PATH: "C:\\normalized\\bin",
    CODEX_HOME: "C:\\Users\\hide\\AppData\\Local\\Lilt-o\\codex",
    CUSTOM_FLAG: "1"
  });
  assert.equal(captured.startOptions.workingDirectory, "C:\\workspace");
});

test("ChatGPT 認証済みなら Codex thread event を text_delta と session_bound に正規化する", async () => {
  const events = [];
  const runtime = new AgentRuntime({
    authService: createAuthService("authenticated"),
    createSession: async () => ({
      id: null,
      async runStreamed() {
        async function* stream() {
          yield { type: "thread.started", thread_id: "thread-1" };
          yield { type: "item.started", item: { id: "r1", type: "reasoning", text: "考え中" } };
          yield { type: "item.completed", item: { id: "r1", type: "reasoning", text: "考え中" } };
          yield { type: "item.updated", item: { id: "m1", type: "agent_message", text: "hello" } };
          yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: "hello world" } };
        }
        return { events: stream() };
      }
    }),
    logger: { info() {}, error() {} }
  });

  const result = await runtime.submitPrompt("test", createProviderSettings(), {
    requestId: "req-1",
    conversationId: "conv-1",
    onLoopEvent: (event) => events.push(event)
  });

  assert.equal(result.ok, true);
  assert.equal(result.text, "hello world");
  assert.deepEqual(events[0], {
    type: "session_bound",
    requestId: "req-1",
    conversationId: "conv-1",
    agentSessionId: "thread-1"
  });
  assert.ok(events.some((event) => event.type === "thinking_start"));
  assert.ok(events.some((event) => event.type === "thinking_end"));
  assert.ok(events.some((event) => event.type === "text_delta" && event.delta === "hello"));
});

test("未認証なら AUTH_REQUIRED を返す", async () => {
  const runtime = new AgentRuntime({
    authService: createAuthService("unauthenticated"),
    createSession: async () => {
      throw new Error("should not be called");
    },
    logger: { info() {}, error() {} }
  });

  const result = await runtime.submitPrompt("test", createProviderSettings());
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "AUTH_REQUIRED");
});

test("API key モードでは保存済み API key と model/baseUrl を使う", async () => {
  let receivedOptions = null;
  const runtime = new AgentRuntime({
    authService: createAuthService("authenticated"),
    createSession: async (options) => {
      receivedOptions = options;
      return {
        id: "thread-api-key",
        async runStreamed() {
          async function* stream() {
            yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: "done" } };
          }
          return { events: stream() };
        }
      };
    },
    logger: { info() {}, error() {} }
  });

  const result = await runtime.submitPrompt(
    "test",
    createProviderSettings({
      activeProvider: "custom-openai-completions",
      customProvider: {
        name: "OpenAI API Key",
        baseUrl: "https://example.com/v1",
        apiKey: "sk-test",
        modelId: TEST_CUSTOM_MODEL_ID
      }
    })
  );

  assert.equal(result.ok, true);
  assert.equal(result.text, "done");
  assert.equal(receivedOptions.apiKey, "sk-test");
  assert.equal(receivedOptions.model.id, TEST_CUSTOM_MODEL_ID);
  assert.equal(receivedOptions.model.baseUrl, "https://example.com/v1");
});

test("ChatGPT 認証モードでも保存済み modelId を使う", async () => {
  let receivedOptions = null;
  const runtime = new AgentRuntime({
    authService: createAuthService("authenticated"),
    createSession: async (options) => {
      receivedOptions = options;
      return {
        id: "thread-oauth",
        async runStreamed() {
          async function* stream() {
            yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: "done" } };
          }
          return { events: stream() };
        }
      };
    },
    logger: { info() {}, error() {} }
  });

  const result = await runtime.submitPrompt(
    "test",
    createProviderSettings({
      customProvider: {
        name: "OpenAI API Key",
        baseUrl: "",
        apiKey: "",
        modelId: TEST_CUSTOM_MODEL_ID
      },
      oauthModelId: TEST_OAUTH_MODEL_ID
    })
  );

  assert.equal(result.ok, true);
  assert.equal(result.text, "done");
  assert.equal(receivedOptions.apiKey, null);
  assert.equal(receivedOptions.model.id, TEST_OAUTH_MODEL_ID);
});

test("ChatGPT 認証モードでは保存済み modelId をそのまま使う", async () => {
  let receivedOptions = null;
  const runtime = new AgentRuntime({
    authService: createAuthService("authenticated"),
    createSession: async (options) => {
      receivedOptions = options;
      return {
        id: "thread-oauth",
        async runStreamed() {
          async function* stream() {
            yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: "done" } };
          }
          return { events: stream() };
        }
      };
    },
    logger: { info() {}, error() {} }
  });

  const result = await runtime.submitPrompt(
    "test",
    createProviderSettings({
      customProvider: {
        name: "OpenAI API Key",
        baseUrl: "",
        apiKey: "",
        modelId: TEST_LEGACY_MODEL_ID
      },
      oauthModelId: TEST_LEGACY_MODEL_ID
    })
  );

  assert.equal(result.ok, true);
  assert.equal(receivedOptions.model.id, TEST_LEGACY_MODEL_ID);
});

test("同じ conversationId は thread.started 後の session を再利用する", async () => {
  const calls = [];
  const runtime = new AgentRuntime({
    authService: createAuthService("authenticated"),
    codexHomeDir: "/tmp/codex-home",
    schedulerBridge: {
      getBridgeEnv(sessionId) {
        return { LILTO_CRON_SESSION_ID: sessionId };
      }
    },
    createSession: async (options) => {
      calls.push(options);
      const threadId = options.threadId || null;
      return {
        id: threadId,
        async runStreamed() {
          async function* stream() {
            if (!threadId) {
              yield { type: "thread.started", thread_id: "thread-reused" };
            }
            yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: "ok" } };
          }
          return { events: stream() };
        }
      };
    },
    logger: { info() {}, error() {} }
  });

  await runtime.submitPrompt("first", createProviderSettings(), { requestId: "req-1", conversationId: "conv-1" });
  await runtime.submitPrompt("second", createProviderSettings(), { requestId: "req-2", conversationId: "conv-1" });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].threadId, undefined);
  assert.equal(calls[0].codexHomeDir, "/tmp/codex-home");
  assert.equal(calls[0].schedulerSessionId, "conv-1");
});

test("backendSessionId が渡されれば再起動後でも既存 thread を resume する", async () => {
  const calls = [];
  const runtime = new AgentRuntime({
    authService: createAuthService("authenticated"),
    createSession: async (options) => {
      calls.push(options);
      return {
        id: options.threadId || null,
        async runStreamed() {
          async function* stream() {
            yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: "resumed" } };
          }
          return { events: stream() };
        }
      };
    },
    logger: { info() {}, error() {} }
  });

  const result = await runtime.submitPrompt("again", createProviderSettings(), {
    requestId: "req-1",
    conversationId: "conv-1",
    backendSessionId: "thread-restored-1"
  });

  assert.equal(result.ok, true);
  assert.equal(result.text, "resumed");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].threadId, "thread-restored-1");
  assert.equal(calls[0].schedulerSessionId, "thread-restored-1");
});

test("freshContext では既存 thread を resume せず会話への再バインドもしない", async () => {
  const calls = [];
  const runtime = new AgentRuntime({
    authService: createAuthService("authenticated"),
    createSession: async (options) => {
      calls.push(options);
      return {
        id: "thread-fresh-1",
        async runStreamed() {
          async function* stream() {
            yield { type: "thread.started", thread_id: "thread-fresh-1" };
            yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: "fresh" } };
          }
          return { events: stream() };
        }
      };
    },
    logger: { info() {}, error() {} }
  });

  const first = await runtime.submitPrompt("again", createProviderSettings(), {
    requestId: "req-1",
    conversationId: "conv-1",
    backendSessionId: "thread-restored-1",
    freshContext: true
  });
  const second = await runtime.submitPrompt("again-2", createProviderSettings(), {
    requestId: "req-2",
    conversationId: "conv-1",
    freshContext: true
  });
  const resumed = await runtime.submitPrompt("resume", createProviderSettings(), {
    requestId: "req-3",
    conversationId: "conv-1",
    backendSessionId: "thread-restored-1"
  });

  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(resumed.ok, true);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].threadId, undefined);
  assert.equal(calls[1].threadId, undefined);
  assert.equal(calls[2].threadId, "thread-restored-1");
});

test("scheduler follow-up と heartbeat freshContext は補助 thread として作成する", async () => {
  const calls = [];
  const runtime = new AgentRuntime({
    authService: createAuthService("authenticated"),
    createSession: async (options) => {
      calls.push(options);
      return {
        id: "thread-aux-1",
        async runStreamed() {
          async function* stream() {
            yield { type: "thread.started", thread_id: "thread-aux-1" };
            yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: "ok" } };
          }
          return { events: stream() };
        }
      };
    },
    logger: { info() {}, error() {} }
  });

  await runtime.submitPrompt(
    "以下はこの会話で発火した scheduler 通知です。\n通知文言: test\n続きの処理: noop",
    createProviderSettings(),
    { requestId: "req-1", conversationId: "conv-1", freshContext: true }
  );
  await runtime.submitPrompt("heartbeat", createProviderSettings(), {
    requestId: "req-2",
    conversationId: "conv-2",
    freshContext: true,
    mode: "heartbeat"
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].ephemeralThread, true);
  assert.equal(calls[0].serviceName, "lilto-background");
  assert.equal(calls[1].ephemeralThread, true);
  assert.equal(calls[1].serviceName, "lilto-background");
});

test("refreshPlugins 後は次回送信で session を再作成する", async () => {
  let sessionCount = 0;
  const runtime = new AgentRuntime({
    authService: createAuthService("authenticated"),
    createSession: async () => {
      sessionCount += 1;
      return {
        id: `thread-${sessionCount}`,
        async runStreamed() {
          async function* stream() {
            yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: "done" } };
          }
          return { events: stream() };
        }
      };
    },
    logger: { info() {}, error() {} }
  });

  await runtime.submitPrompt("first", createProviderSettings(), { requestId: "req-1", conversationId: "conv-1" });
  runtime.refreshPlugins();
  await runtime.submitPrompt("second", createProviderSettings(), { requestId: "req-2", conversationId: "conv-1" });

  assert.equal(sessionCount, 2);
});

test("タイマー依頼は cron 使用ルールを内部 prompt に補強する", async () => {
  let receivedInput = null;
  const runtime = new AgentRuntime({
    authService: createAuthService("authenticated"),
    createSession: async () => ({
      id: "thread-scheduler",
      async runStreamed(input) {
        receivedInput = input;
        async function* stream() {
          yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: "done" } };
        }
        return { events: stream() };
      }
    }),
    logger: { info() {}, error() {} }
  });

  const result = await runtime.submitPrompt("30秒後におしえて", createProviderSettings());

  assert.equal(result.ok, true);
  assert.match(receivedInput, /30秒後におしえて/);
  assert.match(receivedInput, /MUST use the `cron` MCP tool/);
  assert.match(receivedInput, /Never use sleep/);
});

test("scheduler follow-up prompt には cron 強制ルールを再注入しない", async () => {
  let receivedInput = null;
  const runtime = new AgentRuntime({
    authService: createAuthService("authenticated"),
    createSession: async () => ({
      id: "thread-follow-up",
      async runStreamed(input) {
        receivedInput = input;
        async function* stream() {
          yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: "done" } };
        }
        return { events: stream() };
      }
    }),
    logger: { info() {}, error() {} }
  });

  const followUpPrompt = [
    "以下はこの会話で発火した scheduler 通知です。",
    "通知文言: 30秒経過しました。",
    "続きの処理: alpha.co.jp を開く"
  ].join("\n");

  const result = await runtime.submitPrompt(followUpPrompt, createProviderSettings());

  assert.equal(result.ok, true);
  assert.equal(receivedInput, followUpPrompt);
});

test("proxy precheck 失敗は PROXY_CONNECTION_FAILED に正規化する", async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(403, { "content-type": "text/plain" });
    res.end("proxy required");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  process.env.LILTO_E2E_MOCK = "1";
  process.env.LILTO_PROXY_TEST_URL = `http://127.0.0.1:${port}/proxy-check`;

  try {
    const runtime = new AgentRuntime({
      authService: createAuthService("authenticated"),
      createSession: async () => {
        throw new Error("should not be called");
      },
      logger: { info() {}, error() {} }
    });

    const result = await runtime.submitPrompt(
      "test",
      createProviderSettings({
        activeProvider: "custom-openai-completions",
        customProvider: {
          name: "OpenAI API Key",
          baseUrl: "https://example.com/v1",
          apiKey: "sk-test",
          modelId: TEST_CUSTOM_MODEL_ID
        },
        networkProxy: {
          useProxy: false
        }
      })
    );

    assert.equal(result.ok, false);
    assert.equal(result.error.code, "PROXY_CONNECTION_FAILED");
  } finally {
    delete process.env.LILTO_E2E_MOCK;
    delete process.env.LILTO_PROXY_TEST_URL;
    await new Promise((resolve) => server.close(resolve));
  }
});

test("proxy precheck は useProxy=true で設定済み HTTP proxy を通す", { concurrency: false }, async () => {
  const fixture = await createProxyFixture();
  const envKeys = [
    "LILTO_E2E_MOCK",
    "LILTO_PROXY_TEST_URL",
    "HTTP_PROXY",
    "http_proxy",
    "HTTPS_PROXY",
    "https_proxy",
    "NO_PROXY",
    "no_proxy"
  ];
  const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
  Object.assign(process.env, {
    LILTO_E2E_MOCK: "1",
    LILTO_PROXY_TEST_URL: fixture.targetUrl,
    HTTP_PROXY: fixture.proxyUrl,
    http_proxy: fixture.proxyUrl,
    HTTPS_PROXY: fixture.proxyUrl,
    https_proxy: fixture.proxyUrl,
    NO_PROXY: ".lilto-e2e.invalid",
    no_proxy: ".lilto-e2e.invalid"
  });

  try {
    const runtime = new AgentRuntime({
      authService: createAuthService("authenticated"),
      createSession: async () => {
        throw new Error("mocked proxy check should not create a session");
      },
      logger: { info() {}, error() {} }
    });

    const result = await runtime.submitPrompt(
      "test",
      createProviderSettings({
        networkProxy: {
          useProxy: true
        }
      })
    );

    assert.equal(result.ok, true);
    assert.match(result.text, /^\[E2E_MOCK_FINAL\]/);
  } finally {
    for (const [key, value] of previousEnv.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    await fixture.close();
  }
});

test("Windows sandbox 有効時は workspace-write と Codex config override を渡す", async () => {
  let receivedOptions = null;
  const runtime = new AgentRuntime({
    authService: createAuthService("authenticated"),
    platform: "win32",
    createSession: async (options) => {
      receivedOptions = options;
      return {
        id: "thread-windows-sandbox",
        async runStreamed() {
          async function* stream() {
            yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: "done" } };
          }
          return { events: stream() };
        }
      };
    },
    logger: { info() {}, error() {} }
  });

  const result = await runtime.submitPrompt(
    "test",
    createProviderSettings({
      windowsSandbox: {
        mode: "elevated",
        privateDesktop: false
      }
    })
  );

  assert.equal(result.ok, true);
  assert.equal(receivedOptions.sandboxMode, "workspace-write");
  assert.deepEqual(receivedOptions.config, {
    windows: {
      sandbox: "elevated",
      sandbox_private_desktop: false
    }
  });
});

test("createCodexThreadFromAppServer は app-server の混在 sandbox schema へ合わせる", async () => {
  const requests = [];
  const startMock = mock.method(CodexAppServerClient.prototype, "start", async function () {});
  const requestMock = mock.method(CodexAppServerClient.prototype, "request", async function (method, params) {
    requests.push({ method, params });
    if (method === "thread/start") {
      return { thread: { id: `thread-${requests.length}` } };
    }
    if (method === "turn/start") {
      return { turn: { id: `turn-${requests.length}` } };
    }
    return {};
  });
  const nextNotificationMock = mock.method(CodexAppServerClient.prototype, "nextNotification", async function () {
    if (!this.__testDeliveredThreadStarted) {
      this.__testDeliveredThreadStarted = true;
      return { method: "thread/started", params: { thread: { id: "thread-test" } } };
    }
    return { method: "turn/completed", params: { turn: { status: "completed" } } };
  });
  const closeMock = mock.method(CodexAppServerClient.prototype, "close", function () {});

  try {
    const defaultThread = await createCodexThreadFromAppServer({
      apiKey: "sk-test",
      cwd: "C:\\workspace",
      additionalDirectories: ["C:\\extra"],
      codexHomeDir: "C:\\codex-home",
      homeDir: "C:\\home"
    });
    const defaultRun = await defaultThread.runStreamed("hello");
    for await (const _event of defaultRun.events) {
      // drain
    }

    const workspaceThread = await createCodexThreadFromAppServer({
      apiKey: "sk-test",
      cwd: "C:\\workspace",
      additionalDirectories: ["C:\\extra"],
      codexHomeDir: "C:\\codex-home",
      homeDir: "C:\\home",
      sandboxMode: "workspace-write"
    });
    const workspaceRun = await workspaceThread.runStreamed("hello");
    for await (const _event of workspaceRun.events) {
      // drain
    }

    const threadStarts = requests.filter((entry) => entry.method === "thread/start");
    const turnStarts = requests.filter((entry) => entry.method === "turn/start");

    assert.equal(threadStarts[0]?.params?.sandbox, "danger-full-access");
    assert.deepEqual(turnStarts[0]?.params?.sandboxPolicy, {
      type: "dangerFullAccess",
      networkAccess: true
    });
    assert.equal(threadStarts[1]?.params?.sandbox, "workspace-write");
    assert.deepEqual(turnStarts[1]?.params?.sandboxPolicy, {
      type: "workspaceWrite",
      writableRoots: ["C:\\workspace", "C:\\extra"],
      networkAccess: true
    });
  } finally {
    closeMock.mock.restore();
    nextNotificationMock.mock.restore();
    requestMock.mock.restore();
    startMock.mock.restore();
  }
});

test("Windows sandbox setup required エラーを標準化する", async () => {
  const runtime = new AgentRuntime({
    authService: createAuthService("authenticated"),
    platform: "win32",
    createSession: async () => ({
      id: null,
      async runStreamed() {
        async function* stream() {
          yield {
            type: "item.completed",
            item: {
              id: "err-1",
              type: "error",
              error: { message: "sandbox setup required: rerun the sandbox setup" }
            }
          };
        }
        return { events: stream() };
      }
    }),
    logger: { info() {}, error() {} }
  });

  const result = await runtime.submitPrompt(
    "test",
    createProviderSettings({
      windowsSandbox: {
        mode: "unelevated",
        privateDesktop: true
      }
    })
  );

  assert.equal(result.ok, false);
  assert.equal(result.error.code, "WINDOWS_SANDBOX_SETUP_REQUIRED");
});

test("refreshProviderSettings は既存 session cache を破棄する", async () => {
  const calls = [];
  const runtime = new AgentRuntime({
    authService: createAuthService("authenticated"),
    createSession: async (options) => {
      calls.push(options);
      return {
        id: null,
        async runStreamed() {
          async function* stream() {
            yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: "done" } };
          }
          return { events: stream() };
        }
      };
    },
    logger: { info() {}, error() {} }
  });

  await runtime.submitPrompt("first", createProviderSettings());
  runtime.refreshProviderSettings();
  await runtime.submitPrompt("second", createProviderSettings());

  assert.equal(calls.length, 2);
});

test("item.completed の error item は失敗として返す", async () => {
  const runtime = new AgentRuntime({
    authService: createAuthService("authenticated"),
    createSession: async () => ({
      id: null,
      async runStreamed() {
        async function* stream() {
          yield { type: "thread.started", thread_id: "thread-1" };
          yield {
            type: "item.completed",
            item: {
              id: "err-1",
              type: "error",
              error: { code: "tool_error", message: "scheduler bridge unavailable" }
            }
          };
        }
        return { events: stream() };
      }
    }),
    logger: { info() {}, error() {} }
  });

  const result = await runtime.submitPrompt("test", createProviderSettings(), {
    requestId: "req-1",
    conversationId: "conv-1"
  });

  assert.equal(result.ok, false);
  assert.equal(result.error.code, "AGENT_EXECUTION_FAILED");
  assert.match(result.error.message, /scheduler bridge unavailable/);
});

test("追加指示は準備中の同じ会話を待ち、実行や終了イベントを増やさない", async () => {
  let ready;
  const preparation = new Promise((resolve) => { ready = resolve; });
  let finish;
  const completion = new Promise((resolve) => { finish = resolve; });
  const inputs = [];
  const events = [];
  let starts = 0;
  const runtime = new AgentRuntime({
    authService: createAuthService(),
    createSession: async () => {
      await preparation;
      return {
        id: "backend-a",
        async steer(input) { inputs.push(input); },
        async runStreamed() {
          starts++;
          return { events: (async function* () {
            await completion;
            yield { type: "item.completed", item: { id: "answer", type: "agent_message", text: inputs.join(" / ") } };
          })() };
        }
      };
    }
  });
  const response = runtime.submitPrompt("first", createProviderSettings(), {
    requestId: "request-a", conversationId: "conversation-a", onLoopEvent: (event) => events.push(event)
  });
  const first = runtime.steerPrompt("focus on tests", "conversation-a");
  assert.equal((await runtime.steerPrompt("wrong", "conversation-b")).error.code, "NO_ACTIVE_TURN");
  ready();
  assert.equal((await first).ok, true);
  assert.equal((await runtime.steerPrompt("answer briefly", "conversation-a")).ok, true);
  assert.equal(starts, 1);
  assert.deepEqual(inputs, ["focus on tests", "answer briefly"]);
  assert.equal(events.filter((event) => event.type === "run_end").length, 0);
  finish();
  assert.equal((await response).text, "focus on tests / answer briefly");
  assert.equal((await runtime.steerPrompt("too late", "conversation-a")).error.code, "NO_ACTIVE_TURN");
});

test("準備に失敗した場合は待機中の追加指示も失敗で解決する", async () => {
  let fail;
  const preparation = new Promise((_resolve, reject) => { fail = reject; });
  const runtime = new AgentRuntime({ authService: createAuthService(), createSession: async () => preparation });
  const response = runtime.submitPrompt("first", createProviderSettings(), { requestId: "req", conversationId: "a" });
  const steer = runtime.steerPrompt("second", "a");
  fail(new Error("startup failed"));
  assert.equal((await response).ok, false);
  assert.equal((await steer).error.code, "NO_ACTIVE_TURN");
});

test("App Server の追加指示は expectedTurnId と同じ接続を使い、終了後は拒否する", async () => {
  const requests = [];
  const mocks = [
    mock.method(CodexAppServerClient.prototype, "start", async () => {}),
    mock.method(CodexAppServerClient.prototype, "request", async (method, params) => {
      requests.push({ method, params });
      if (method === "thread/start") return { thread: { id: "thread-steer" } };
      if (method === "turn/start") return { turn: { id: "turn-steer" } };
      if (method === "turn/steer" && params.input[0].text === "reject") throw new Error("turn no longer active");
      return { turnId: "turn-steer" };
    }),
    mock.method(CodexAppServerClient.prototype, "nextNotification", async () => ({
      method: "turn/completed", params: { turn: { status: "completed" } }
    })),
    mock.method(CodexAppServerClient.prototype, "close", () => {})
  ];
  try {
    const thread = await createCodexThreadFromAppServer({ apiKey: null, cwd: process.cwd() });
    await assert.rejects(thread.steer("early"), /実行中のターン/);
    const run = await thread.runStreamed("first", { images: [{ name: "clip.png", dataUrl: "data:image/png;base64,aGVsbG8=" }] });
    assert.deepEqual(requests.find((r) => r.method === "turn/start").params.input,
      [{ type: "text", text: "first" }, { type: "image", url: "data:image/png;base64,aGVsbG8=" }]);
    await thread.steer("change direction");
    assert.deepEqual(requests.find((request) => request.method === "turn/steer"), {
      method: "turn/steer", params: {
        threadId: "thread-steer", expectedTurnId: "turn-steer",
        input: [{ type: "text", text: "change direction" }]
      }
    });
    const image = { name: "clip.png", dataUrl: "data:image/png;base64,aGVsbG8=" };
    await thread.steer("", [image]);
    assert.deepEqual(requests.filter((r) => r.method === "turn/steer").at(-1).params.input,
      [{ type: "image", url: image.dataUrl }]);
    await assert.rejects(thread.steer("reject"), /no longer active/);
    for await (const _event of run.events) {}
    await assert.rejects(thread.steer("late"), /実行中のターン/);
    assert.equal(requests.filter((request) => request.method === "turn/start").length, 1);
  } finally {
    for (const entry of mocks) entry.mock.restore();
  }
});

test("起動準備中の中断は追加指示の待機も解消し、新しいターンを起動しない", async () => {
  let ready;
  const preparation = new Promise((resolve) => { ready = resolve; });
  let starts = 0;
  const runtime = new AgentRuntime({
    authService: createAuthService(),
    createSession: async () => {
      await preparation;
      return { id: "backend", async runStreamed() { starts++; return { events: (async function* () {})() }; } };
    }
  });
  const response = runtime.submitPrompt("first", createProviderSettings(), { requestId: "req", conversationId: "a" });
  const steer = runtime.steerPrompt("second", "a");
  runtime.abort("a");
  assert.equal((await steer).error.code, "NO_ACTIVE_TURN");
  ready();
  assert.equal((await response).error.code, "ABORTED");
  assert.equal(starts, 0);
});

function deferredRun() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("2会話の実行・進捗・追加指示・中断は分離し、片方の終了後も busy を保持する", async () => {
  const started = { a: deferredRun(), b: deferredRun() };
  const finish = { a: deferredRun(), b: deferredRun() };
  const signals = {};
  const additions = { a: [], b: [] };
  const events = { a: [], b: [] };
  const environments = {};
  const runtime = new AgentRuntime({
    authService: createAuthService(),
    createSession: async (options) => {
      const id = options.schedulerSessionId;
      environments[id] = options.environment;
      return {
        id,
        async steer(text) { additions[id].push(text); },
        async runStreamed(_text, { signal }) {
          signals[id] = signal;
          signal.addEventListener("abort", () => finish[id].resolve(), { once: true });
          started[id].resolve();
          return { events: (async function* () {
            yield { type: "item.started", item: { id: `${id}-tool`, type: "command_execution", command: `tool-${id}`, status: "in_progress" } };
            await finish[id].promise;
            yield { type: "item.completed", item: { id: `${id}-answer`, type: "agent_message", text: `${id}: ${additions[id].join("/")}` } };
          })() };
        }
      };
    }
  });
  const a = runtime.submitPrompt("A", createProviderSettings(), { requestId: "req-a", conversationId: "a", onLoopEvent: (e) => events.a.push(e) });
  const b = runtime.submitPrompt("B", createProviderSettings(), { requestId: "req-b", conversationId: "b", onLoopEvent: (e) => events.b.push(e) });
  await Promise.all([started.a.promise, started.b.promise]);
  assert.equal(runtime.isBusy, true);
  assert.equal((await runtime.submitPrompt("duplicate", createProviderSettings(), { requestId: "duplicate", conversationId: "a" })).error.code, "CONVERSATION_BUSY");
  assert.equal((await runtime.steerPrompt("only A", "a")).ok, true);
  assert.equal((await runtime.steerPrompt("only B", "b")).ok, true);
  runtime.abort("unknown");
  assert.equal(signals.a.aborted, false);
  runtime.abort("a");
  assert.equal((await a).error.code, "ABORTED");
  assert.equal(signals.b.aborted, false);
  assert.equal(runtime.isBusy, true);
  assert.equal((await runtime.steerPrompt("B continues", "b")).ok, true);
  finish.b.resolve();
  assert.equal((await b).text, "b: only B/B continues");
  assert.equal(runtime.isBusy, false);
  assert.deepEqual(additions.a, ["only A"]);
  assert.ok(events.a.every((e) => e.requestId === "req-a"));
  assert.ok(events.b.every((e) => e.requestId === "req-b"));
  assert.ok(events.a.some((e) => e.type === "tool_execution_start" && e.toolCallId === "a-tool"));
  assert.ok(events.b.some((e) => e.type === "tool_execution_start" && e.toolCallId === "b-tool"));
  assert.equal(environments.a.HTTP_PROXY, "");
});

test("別会話の準備失敗は進行中の応答・追加指示・busy 状態に影響しない", async () => {
  const started = deferredRun();
  const finish = deferredRun();
  let instructions = "";
  const runtime = new AgentRuntime({
    authService: createAuthService(),
    createSession: async ({ schedulerSessionId }) => {
      if (schedulerSessionId === "bad") throw new Error("isolated startup failure");
      return {
        id: schedulerSessionId,
        async steer(text) { instructions = text; },
        async runStreamed() {
          started.resolve();
          return { events: (async function* () {
            await finish.promise;
            yield { type: "item.completed", item: { id: "answer", type: "agent_message", text: instructions } };
          })() };
        }
      };
    }
  });
  const good = runtime.submitPrompt("good", createProviderSettings(), { requestId: "good", conversationId: "good" });
  await started.promise;
  const bad = await runtime.submitPrompt("bad", createProviderSettings(), { requestId: "bad", conversationId: "bad" });
  assert.equal(bad.ok, false);
  assert.equal(runtime.isBusy, true);
  assert.equal((await runtime.steerPrompt("still working", "good")).ok, true);
  finish.resolve();
  assert.equal((await good).text, "still working");
  assert.equal(runtime.isBusy, false);
});

test("isConversationRunning は帰属先の会話（renderer ID／backend ID）を判定し、forgetConversation は対象キャッシュだけを落とす", () => {
  const runtime = new AgentRuntime({ authService: createAuthService() });
  runtime.runningRequests.set(Symbol(), { conversationId: "ui-1", controller: new AbortController() });
  runtime.runningRequests.set(Symbol(), { controller: new AbortController() });
  runtime.conversationThreads.set("ui-1", "thread-1");
  assert.equal(runtime.isConversationRunning("ui-1"), true);
  assert.equal(runtime.isConversationRunning("thread-1"), true);
  assert.equal(runtime.isConversationRunning("other"), false);

  const signature = (conversationId) => JSON.stringify({ conversationId, apiKey: "" });
  runtime.sessionCache.set(signature("ui-1"), {});
  runtime.sessionCache.set(signature("thread-1"), {});
  runtime.sessionCache.set(signature("keep"), {});
  runtime.conversationThreads.set("keep", "thread-keep");
  runtime.forgetConversation("thread-1");
  assert.equal(runtime.conversationThreads.has("ui-1"), false);
  assert.equal(runtime.conversationThreads.get("keep"), "thread-keep");
  assert.deepEqual([...runtime.sessionCache.keys()], [signature("keep")]);
});

test("モデルを A から B へ切り替えると、同じ会話の次ターンは同じスレッドを resume.model=B / turn/start.model=B で実行する", async () => {
  const requests = [];
  const startMock = mock.method(CodexAppServerClient.prototype, "start", async function () {});
  const requestMock = mock.method(CodexAppServerClient.prototype, "request", async function (method, params) {
    requests.push({ method, params });
    if (method === "thread/start") return { thread: { id: "thread-model-switch" } };
    if (method === "turn/start") return { turn: { id: `turn-${requests.length}` } };
    return {};
  });
  const nextNotificationMock = mock.method(CodexAppServerClient.prototype, "nextNotification", async function () {
    if (!this.__testThreadStarted) {
      this.__testThreadStarted = true;
      return { method: "thread/started", params: { thread: { id: "thread-model-switch" } } };
    }
    return { method: "turn/completed", params: { turn: { status: "completed" } } };
  });
  const closeMock = mock.method(CodexAppServerClient.prototype, "close", function () {});

  try {
    const runtime = new AgentRuntime({
      authService: createAuthService("authenticated"),
      logger: { info() {}, error() {} }
    });

    const first = await runtime.submitPrompt("first", createProviderSettings({ oauthModelId: "model-a" }), {
      requestId: "req-1",
      conversationId: "conv-model-switch"
    });
    assert.equal(first.ok, true);

    // Mirrors what providers:saveModel does after persisting a new model: invalidate the session cache.
    runtime.refreshProviderSettings();

    const second = await runtime.submitPrompt("second", createProviderSettings({ oauthModelId: "model-b" }), {
      requestId: "req-2",
      conversationId: "conv-model-switch"
    });
    assert.equal(second.ok, true);

    const threadStarts = requests.filter((entry) => entry.method === "thread/start");
    const threadResumes = requests.filter((entry) => entry.method === "thread/resume");
    const turnStarts = requests.filter((entry) => entry.method === "turn/start");

    assert.equal(threadStarts.length, 1);
    assert.equal(threadStarts[0].params.model, "model-a");
    assert.equal(threadResumes.length, 1);
    assert.equal(threadResumes[0].params.threadId, "thread-model-switch");
    assert.equal(threadResumes[0].params.model, "model-b");
    assert.equal(turnStarts.length, 2);
    assert.equal(turnStarts[0].params.model, "model-a");
    assert.equal(turnStarts[1].params.model, "model-b");
    assert.equal(turnStarts[1].params.threadId, "thread-model-switch");
  } finally {
    closeMock.mock.restore();
    nextNotificationMock.mock.restore();
    requestMock.mock.restore();
    startMock.mock.restore();
  }
});
