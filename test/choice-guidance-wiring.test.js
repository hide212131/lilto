const test = require("node:test");
const assert = require("node:assert/strict");
const { mock } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createCodexThreadFromAppServer, createCodexThreadFromSdk } = require("../dist/main/agent-sdk.js");
const { CodexAppServerClient } = require("../dist/main/codex-app-server-client.js");
const { resolveBrowserInstructionUpdate, BROWSER_INSTRUCTION_CONTEXT_KEY, CHOICE_GUIDANCE_CONTEXT_KEY, CHOICE_GUIDANCE_TEXT } = require("../dist/main/agent-sdk-config.js");
const { BrowserInstructionStateStore } = require("../dist/main/browser-instruction-state-store.js");

const silent = { info() {}, error() {} };
const dirs = [];
test.after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }); });
function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lilto-choice-guidance-"));
  dirs.push(dir);
  return path.join(dir, "state.json");
}

function mockAppServer() {
  const requests = [];
  const mocks = [
    mock.method(CodexAppServerClient.prototype, "start", async function () {}),
    mock.method(CodexAppServerClient.prototype, "request", async function (method, params) {
      requests.push({ method, params });
      if (method === "thread/start") return { thread: { id: `thread-${requests.length}` } };
      if (method === "turn/start") return { turn: { id: `turn-${requests.length}` } };
      return {};
    }),
    mock.method(CodexAppServerClient.prototype, "nextNotification", async function () {
      return { method: "turn/completed", params: { turn: { status: "completed" } } };
    }),
    mock.method(CodexAppServerClient.prototype, "close", function () {})
  ];
  return { requests, restore: () => mocks.forEach((m) => m.mock.restore()) };
}

async function drain(thread, options) {
  const run = await thread.runStreamed("hello", options);
  for await (const _ of run.events) { /* drain */ }
}

test("App Server: choiceGuidance alone (no browserRun) adds only the choice-guidance additionalContext item", async () => {
  const server = mockAppServer();
  try {
    const thread = await createCodexThreadFromAppServer({ apiKey: "k", cwd: "/w", codexHomeDir: "/c", homeDir: "/h", choiceGuidance: true });
    await drain(thread, {});
    const turn = server.requests.find((r) => r.method === "turn/start").params;
    assert.deepEqual(turn.additionalContext, { [CHOICE_GUIDANCE_CONTEXT_KEY]: { kind: "application", value: CHOICE_GUIDANCE_TEXT } });
  } finally { server.restore(); }
});

test("App Server: choiceGuidance false and no browserRun sends no additionalContext at all", async () => {
  const server = mockAppServer();
  try {
    const thread = await createCodexThreadFromAppServer({ apiKey: "k", cwd: "/w", codexHomeDir: "/c", homeDir: "/h", choiceGuidance: false });
    await drain(thread, {});
    const turn = server.requests.find((r) => r.method === "turn/start").params;
    assert.equal("additionalContext" in turn, false);
  } finally { server.restore(); }
});

test("App Server: choiceGuidance and a browserRun update coexist as two independent additionalContext items", async () => {
  const server = mockAppServer();
  try {
    const store = new BrowserInstructionStateStore({ filePath: tmpFile(), logger: silent });
    const thread = await createCodexThreadFromAppServer({ apiKey: "k", cwd: "/w", codexHomeDir: "/c", homeDir: "/h", choiceGuidance: true, instructionStore: store });
    const update = resolveBrowserInstructionUpdate({ enabled: true, evaluateEnabled: false });
    await drain(thread, { browserRun: { update, launch: { command: "n", args: [], env: {} } } });
    const turn = server.requests.find((r) => r.method === "turn/start").params;
    assert.deepEqual(Object.keys(turn.additionalContext).sort(), [BROWSER_INSTRUCTION_CONTEXT_KEY, CHOICE_GUIDANCE_CONTEXT_KEY].sort());
    assert.equal(turn.additionalContext[CHOICE_GUIDANCE_CONTEXT_KEY].value, CHOICE_GUIDANCE_TEXT);
    assert.equal(turn.additionalContext[BROWSER_INSTRUCTION_CONTEXT_KEY].value, update.text);
  } finally { server.restore(); }
});

test("pure SDK: choiceGuidance appends to, never replaces, an app-passed developer_instructions string", async () => {
  const captured = { config: null };
  await createCodexThreadFromSdk(
    { apiKey: "k", choiceGuidance: true, config: { developer_instructions: "既存の指示" } },
    {
      createCodex: (options) => {
        captured.config = options.config;
        return { startThread: () => ({ id: "t" }), resumeThread: () => ({ id: "t" }) };
      },
      resolveEnvironment: async () => ({})
    }
  );
  assert.equal(captured.config.developer_instructions, `既存の指示\n\n${CHOICE_GUIDANCE_TEXT}`);
});

test("pure SDK: choiceGuidance false leaves config untouched", async () => {
  const captured = { config: null };
  await createCodexThreadFromSdk(
    { apiKey: "k", choiceGuidance: false, config: { developer_instructions: "既存の指示" } },
    {
      createCodex: (options) => {
        captured.config = options.config;
        return { startThread: () => ({ id: "t" }), resumeThread: () => ({ id: "t" }) };
      },
      resolveEnvironment: async () => ({})
    }
  );
  assert.equal(captured.config.developer_instructions, "既存の指示");
});
