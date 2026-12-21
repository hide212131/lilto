const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { ProviderSettingsService } = require("../dist/main/provider-settings.js");

const TEST_OAUTH_MODEL_ID = "model-oauth-alpha";
const TEST_CUSTOM_MODEL_ID = "model-custom-alpha";
const TEST_LEGACY_MODEL_ID = "legacy-model-alpha";

test("ProviderSettingsService は保存した設定を再読込できる", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-"));
  const storagePath = path.join(tempDir, "providers.json");

  const service = new ProviderSettingsService({
    storagePath,
    logger: { info() {}, error() {} }
  });

  const saveResult = service.save({
    activeProvider: "custom-openai-completions",
    oauthProvider: "openai-codex",
    oauthModelId: TEST_OAUTH_MODEL_ID,
    customProvider: {
      name: "my-custom",
      baseUrl: "https://example.com/v1",
      apiKey: "secret",
      modelId: TEST_CUSTOM_MODEL_ID
    },
    networkProxy: {
      useProxy: true
    },
    windowsSandbox: {
      mode: "unelevated",
      privateDesktop: false
    },
    heartbeatSettings: {
      enabled: true,
      filePath: "/tmp/HEARTBEAT.md",
      intervalMinutes: 45,
      showDesktopNotifications: false
    },
    chatSettings: {
      enterToSend: true,
      globalShortcut: "Control+L",
      showToolExecutionDetails: true
    }
  });

  assert.equal(saveResult.ok, true);
  assert.equal(service.getState().activeProvider, "custom-openai-completions");

  const reloaded = new ProviderSettingsService({
    storagePath,
    logger: { info() {}, error() {} }
  });

  const state = reloaded.getState();
  assert.equal(state.activeProvider, "custom-openai-completions");
  assert.equal(state.oauthProvider, "openai-codex");
  assert.equal(state.oauthModelId, TEST_OAUTH_MODEL_ID);
  assert.equal(state.customProvider.name, "my-custom");
  assert.equal(state.customProvider.baseUrl, "https://example.com/v1");
  assert.equal(state.networkProxy.useProxy, true);
  assert.equal(state.windowsSandbox.mode, "unelevated");
  assert.equal(state.windowsSandbox.privateDesktop, false);
  assert.equal(state.heartbeatSettings.enabled, true);
  assert.equal(state.heartbeatSettings.filePath, "/tmp/HEARTBEAT.md");
  assert.equal(state.heartbeatSettings.intervalMinutes, 45);
  assert.equal(state.heartbeatSettings.showDesktopNotifications, false);
  assert.equal(state.chatSettings.showToolExecutionDetails, true);
});

test("ProviderSettingsService は既存設定のツール詳細表示をデフォルト非表示にする", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-legacy-"));
  const storagePath = path.join(tempDir, "providers.json");
  fs.writeFileSync(storagePath, JSON.stringify({
    activeProvider: "oauth",
    customProvider: { name: "", baseUrl: "", apiKey: "", modelId: "" },
    chatSettings: { enterToSend: false, globalShortcut: "CommandOrControl+L" }
  }));

  const service = new ProviderSettingsService({
    storagePath,
    logger: { info() {}, error() {} }
  });

  assert.equal(service.getState().chatSettings.showToolExecutionDetails, false);
});

test("ProviderSettingsService は環境変数の保存先を優先する", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-"));
  const storagePath = path.join(tempDir, "providers-from-env.json");
  const previousPath = process.env.LILTO_PROVIDER_SETTINGS_PATH;
  process.env.LILTO_PROVIDER_SETTINGS_PATH = storagePath;

  try {
    const service = new ProviderSettingsService({
      logger: { info() {}, error() {} }
    });

    const result = service.save({
      activeProvider: "custom-openai-completions",
      oauthProvider: "openai-codex",
      oauthModelId: TEST_OAUTH_MODEL_ID,
      customProvider: {
        name: "env-path",
        baseUrl: "https://example.com/v1",
        apiKey: "secret",
        modelId: TEST_CUSTOM_MODEL_ID
      },
      networkProxy: {
        useProxy: false
      },
      heartbeatSettings: {
        enabled: false,
        filePath: "",
        intervalMinutes: 30,
        showDesktopNotifications: true
      }
    });

    assert.equal(result.ok, true);
    assert.equal(fs.existsSync(storagePath), true);
  } finally {
    if (previousPath === undefined) {
      delete process.env.LILTO_PROVIDER_SETTINGS_PATH;
    } else {
      process.env.LILTO_PROVIDER_SETTINGS_PATH = previousPath;
    }
  }
});

test("ProviderSettingsService は不正 payload を拒否する", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-"));
  const storagePath = path.join(tempDir, "providers.json");

  const service = new ProviderSettingsService({
    storagePath,
    logger: { info() {}, error() {} }
  });

  const result = service.save({ activeProvider: "invalid" });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "INVALID_PROVIDER_SETTINGS");
});

test("ProviderSettingsService は不正な oauthProvider を拒否する", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-"));
  const storagePath = path.join(tempDir, "providers.json");

  const service = new ProviderSettingsService({
    storagePath,
    logger: { info() {}, error() {} }
  });

  const result = service.save({
    activeProvider: "oauth",
    oauthProvider: "invalid-provider",
    oauthModelId: TEST_OAUTH_MODEL_ID,
    customProvider: {
      name: "my-custom",
      baseUrl: "https://example.com/v1",
      apiKey: "secret",
      modelId: TEST_CUSTOM_MODEL_ID
    },
    networkProxy: {
      useProxy: false
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "INVALID_PROVIDER_SETTINGS");
});

test("ProviderSettingsService は不正な networkProxy payload を拒否する", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-"));
  const storagePath = path.join(tempDir, "providers.json");

  const service = new ProviderSettingsService({
    storagePath,
    logger: { info() {}, error() {} }
  });

  const result = service.save({
    activeProvider: "custom-openai-completions",
    oauthProvider: "anthropic",
    oauthModelId: TEST_OAUTH_MODEL_ID,
    customProvider: {
      name: "my-custom",
      baseUrl: "https://example.com/v1",
      apiKey: "secret",
      modelId: TEST_CUSTOM_MODEL_ID
    },
    networkProxy: {
      useProxy: "yes"
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "INVALID_PROVIDER_SETTINGS");
});

test("ProviderSettingsService は heartbeat interval を 30 分既定で補完する", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-"));
  const storagePath = path.join(tempDir, "providers.json");
  fs.writeFileSync(
    storagePath,
    JSON.stringify({
      activeProvider: "oauth",
      oauthProvider: "openai-codex",
      oauthModelId: TEST_OAUTH_MODEL_ID,
      customProvider: {
        name: "legacy",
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
      updatedAt: 123
    }),
    "utf8"
  );

  const service = new ProviderSettingsService({
    storagePath,
    logger: { info() {}, error() {} }
  });
  assert.equal(service.getState().heartbeatSettings.intervalMinutes, 30);
  assert.equal(service.getState().heartbeatSettings.enabled, false);
});

test("ProviderSettingsService は Proxy 環境変数がある場合 useProxy を既定で ON にする", () => {
  const prevHttpProxy = process.env.HTTP_PROXY;
  process.env.HTTP_PROXY = "http://proxy.local:8080";
  try {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-"));
    const storagePath = path.join(tempDir, "providers.json");
    const service = new ProviderSettingsService({
      storagePath,
      logger: { info() {}, error() {} }
    });
    assert.equal(service.getState().networkProxy.useProxy, true);
  } finally {
    if (prevHttpProxy === undefined) {
      delete process.env.HTTP_PROXY;
    } else {
      process.env.HTTP_PROXY = prevHttpProxy;
    }
  }
});

test("ProviderSettingsService は oauthProvider 未設定データを openai-codex へ補完する", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-"));
  const storagePath = path.join(tempDir, "providers.json");
  fs.writeFileSync(
    storagePath,
    JSON.stringify({
      activeProvider: "oauth",
      oauthModelId: "legacy-model",
      customProvider: {
        name: "legacy",
        baseUrl: "https://legacy.example/v1",
        apiKey: "",
        modelId: "legacy-model"
      },
      networkProxy: {
        useProxy: false
      },
      windowsSandbox: {
        mode: "off",
        privateDesktop: true
      },
      updatedAt: 123
    }),
    "utf8"
  );

  const service = new ProviderSettingsService({
    storagePath,
    logger: { info() {}, error() {} }
  });
  const state = service.getState();
  assert.equal(state.oauthProvider, "openai-codex");
  assert.equal(state.oauthModelId, "legacy-model");
});

test("ProviderSettingsService は modelId 未設定データを空のまま保持する", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-"));
  const storagePath = path.join(tempDir, "providers.json");
  fs.writeFileSync(
    storagePath,
    JSON.stringify({
      activeProvider: "oauth",
      oauthProvider: "openai-codex",
      oauthModelId: "",
      customProvider: {
        name: "legacy",
        baseUrl: "",
        apiKey: "",
        modelId: ""
      },
      networkProxy: {
        useProxy: false
      },
      windowsSandbox: {
        mode: "off",
        privateDesktop: true
      },
      updatedAt: 123
    }),
    "utf8"
  );

  const service = new ProviderSettingsService({
    storagePath,
    logger: { info() {}, error() {} }
  });
  const state = service.getState();
  assert.equal(state.oauthModelId, "");
  assert.equal(state.customProvider.modelId, "");
});

test("ProviderSettingsService は未知の modelId をそのまま保持する", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-"));
  const storagePath = path.join(tempDir, "providers.json");
  fs.writeFileSync(
    storagePath,
    JSON.stringify({
      activeProvider: "oauth",
      oauthProvider: "openai-codex",
      oauthModelId: TEST_LEGACY_MODEL_ID,
      customProvider: {
        name: "legacy",
        baseUrl: "",
        apiKey: "",
        modelId: TEST_LEGACY_MODEL_ID
      },
      networkProxy: {
        useProxy: false
      },
      updatedAt: 123
    }),
    "utf8"
  );

  const service = new ProviderSettingsService({
    storagePath,
    logger: { info() {}, error() {} }
  });
  const state = service.getState();
  assert.equal(state.oauthModelId, TEST_LEGACY_MODEL_ID);
  assert.equal(state.customProvider.modelId, TEST_LEGACY_MODEL_ID);
});

test("ProviderSettingsService は windowsSandbox 未設定データを off / privateDesktop=true へ補完する", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-"));
  const storagePath = path.join(tempDir, "providers.json");
  fs.writeFileSync(
    storagePath,
    JSON.stringify({
      activeProvider: "oauth",
      oauthProvider: "openai-codex",
      oauthModelId: TEST_OAUTH_MODEL_ID,
      customProvider: {
        name: "legacy",
        baseUrl: "",
        apiKey: "",
        modelId: TEST_CUSTOM_MODEL_ID
      },
      networkProxy: {
        useProxy: false
      },
      updatedAt: 123
    }),
    "utf8"
  );

  const service = new ProviderSettingsService({
    storagePath,
    logger: { info() {}, error() {} }
  });

  const state = service.getState();
  assert.equal(state.windowsSandbox.mode, "off");
  assert.equal(state.windowsSandbox.privateDesktop, true);
});

test("browserSettings: 旧設定は既定値で補完され、コピーが返る", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-browser-"));
  const storagePath = path.join(tempDir, "providers.json");
  fs.writeFileSync(storagePath, JSON.stringify({ activeProvider: "oauth", customProvider: {} }));
  const service = new ProviderSettingsService({ storagePath, logger: { info() {}, error() {} } });
  const state = service.getState();
  assert.deepEqual(state.browserSettings, { enabled: true, autoOpenOnToolUse: true, evaluateEnabled: false });
  state.browserSettings.enabled = false;
  assert.equal(service.getState().browserSettings.enabled, true);
});

test("browserSettings: ON/OFF 保存・再読込・省略保存で現在値を維持・不正値拒否", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-browser-"));
  const storagePath = path.join(tempDir, "providers.json");
  const options = { storagePath, logger: { info() {}, error() {} } };
  const service = new ProviderSettingsService(options);
  const base = { activeProvider: "oauth", customProvider: { name: "", baseUrl: "", apiKey: "", modelId: "" } };

  const off = service.save({ ...base, browserSettings: { enabled: false, autoOpenOnToolUse: false, evaluateEnabled: true } });
  assert.equal(off.ok, true);
  assert.deepEqual(new ProviderSettingsService(options).getState().browserSettings, { enabled: false, autoOpenOnToolUse: false, evaluateEnabled: true });

  // browserSettings を省略した保存は現在値を維持する（既定値に戻さない）
  const omitted = service.save(base);
  assert.equal(omitted.ok, true);
  assert.deepEqual(omitted.state.browserSettings, { enabled: false, autoOpenOnToolUse: false, evaluateEnabled: true });

  // 旧形式の部分保存（evaluateEnabled なし）でも現在値を維持する
  const partial = service.save({ ...base, browserSettings: { enabled: false, autoOpenOnToolUse: false } });
  assert.equal(partial.ok, true);
  assert.equal(partial.state.browserSettings.evaluateEnabled, true);

  for (const bad of [null, [], "x", {}, { enabled: true }, { enabled: "yes", autoOpenOnToolUse: true }, { enabled: true, autoOpenOnToolUse: 1 }, { enabled: true, autoOpenOnToolUse: true, evaluateEnabled: null }, { enabled: true, autoOpenOnToolUse: true, evaluateEnabled: "true" }, { enabled: true, autoOpenOnToolUse: true, evaluateEnabled: 1 }]) {
    const result = service.save({ ...base, browserSettings: bad });
    assert.equal(result.ok, false, JSON.stringify(bad));
  }
  assert.deepEqual(service.getState().browserSettings, { enabled: false, autoOpenOnToolUse: false, evaluateEnabled: true });

  const on = service.save({ ...base, browserSettings: { enabled: true, autoOpenOnToolUse: true, evaluateEnabled: false } });
  assert.deepEqual(on.state.browserSettings, { enabled: true, autoOpenOnToolUse: true, evaluateEnabled: false });
});

test("browserSettings: 保存ファイル内の不正値は項目ごとに既定値へ戻る", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-browser-"));
  const storagePath = path.join(tempDir, "providers.json");
  fs.writeFileSync(storagePath, JSON.stringify({ browserSettings: { enabled: "no", autoOpenOnToolUse: false } }));
  const service = new ProviderSettingsService({ storagePath, logger: { info() {}, error() {} } });
  assert.deepEqual(service.getState().browserSettings, { enabled: true, autoOpenOnToolUse: false, evaluateEnabled: false });
});

test("saveModel: oauthModelId だけを更新し、他設定・再起動後の値を保持する", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-model-"));
  const storagePath = path.join(tempDir, "providers.json");
  const service = new ProviderSettingsService({ storagePath, logger: { info() {}, error() {} } });

  service.save({
    activeProvider: "oauth",
    oauthProvider: "openai-codex",
    oauthModelId: "model-a",
    customProvider: { name: "my-custom", baseUrl: "https://example.com/v1", apiKey: "secret", modelId: "custom-a" },
    networkProxy: { useProxy: true }
  });

  const result = service.saveModel({ expectedActiveProvider: "oauth", modelId: "model-b" });
  assert.equal(result.ok, true);
  assert.equal(result.state.oauthModelId, "model-b");
  assert.equal(result.state.customProvider.modelId, "custom-a");
  assert.equal(result.state.customProvider.apiKey, "secret");
  assert.equal(result.state.networkProxy.useProxy, true);

  const reloaded = new ProviderSettingsService({ storagePath, logger: { info() {}, error() {} } });
  assert.equal(reloaded.getState().oauthModelId, "model-b");
  assert.equal(reloaded.getState().customProvider.modelId, "custom-a");
});

test("saveModel: カスタムは customProvider.modelId だけを更新する", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-model-"));
  const storagePath = path.join(tempDir, "providers.json");
  const service = new ProviderSettingsService({ storagePath, logger: { info() {}, error() {} } });

  service.save({
    activeProvider: "custom-openai-completions",
    oauthProvider: "openai-codex",
    oauthModelId: "model-a",
    customProvider: { name: "my-custom", baseUrl: "https://example.com/v1", apiKey: "secret", modelId: "custom-a" },
    networkProxy: { useProxy: false }
  });

  const result = service.saveModel({ expectedActiveProvider: "custom-openai-completions", modelId: "custom-b" });
  assert.equal(result.ok, true);
  assert.equal(result.state.customProvider.modelId, "custom-b");
  assert.equal(result.state.oauthModelId, "model-a");
});

test("saveModel: 空 ID は拒否して値を変更しない", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-model-"));
  const storagePath = path.join(tempDir, "providers.json");
  const service = new ProviderSettingsService({ storagePath, logger: { info() {}, error() {} } });
  service.save({
    activeProvider: "oauth",
    oauthProvider: "openai-codex",
    oauthModelId: "model-a",
    customProvider: { name: "", baseUrl: "", apiKey: "", modelId: "" },
    networkProxy: { useProxy: false }
  });

  const result = service.saveModel({ expectedActiveProvider: "oauth", modelId: "   " });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "INVALID_MODEL_ID");
  assert.equal(service.getState().oauthModelId, "model-a");
});

test("saveModel: expectedActiveProvider が現在値と不一致なら競合として拒否する", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-model-"));
  const storagePath = path.join(tempDir, "providers.json");
  const service = new ProviderSettingsService({ storagePath, logger: { info() {}, error() {} } });
  service.save({
    activeProvider: "oauth",
    oauthProvider: "openai-codex",
    oauthModelId: "model-a",
    customProvider: { name: "", baseUrl: "", apiKey: "", modelId: "" },
    networkProxy: { useProxy: false }
  });

  const result = service.saveModel({ expectedActiveProvider: "custom-openai-completions", modelId: "model-b" });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "PROVIDER_MISMATCH");
  assert.equal(service.getState().oauthModelId, "model-a");
});

test("saveModel: 永続化に失敗した場合は従来のファイルとメモリ値を保持する", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-provider-model-"));
  const storagePath = path.join(tempDir, "providers.json");
  const service = new ProviderSettingsService({ storagePath, logger: { info() {}, error() {} } });
  service.save({
    activeProvider: "oauth",
    oauthProvider: "openai-codex",
    oauthModelId: "model-a",
    customProvider: { name: "", baseUrl: "", apiKey: "", modelId: "" },
    networkProxy: { useProxy: false }
  });
  // Replace the destination file with a directory of the same name, so the
  // temp-file-then-rename step fails on any platform (POSIX and Windows both
  // refuse to rename a file onto an existing directory).
  fs.unlinkSync(storagePath);
  fs.mkdirSync(storagePath);
  try {
    const result = service.saveModel({ expectedActiveProvider: "oauth", modelId: "model-b" });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "MODEL_PERSIST_FAILED");
    assert.equal(service.getState().oauthModelId, "model-a");
    assert.equal(fs.statSync(storagePath).isDirectory(), true);
  } finally {
    fs.rmSync(storagePath, { recursive: true, force: true });
  }
});
