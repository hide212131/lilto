const test = require("node:test");
const assert = require("node:assert/strict");

const { AgentRuntime } = require("../dist/main/agent-sdk.js");

const settingsFor = () => ({
  activeProvider: "oauth", oauthProvider: "openai-codex", oauthModelId: "m",
  customProvider: { name: "", baseUrl: "", apiKey: "", modelId: "" }, networkProxy: { useProxy: false },
  windowsSandbox: { mode: "off", privateDesktop: true }, chatSettings: { enterToSend: false, globalShortcut: "x" },
  heartbeatSettings: { enabled: false, intervalMinutes: 30 }, browserSettings: { enabled: true, autoOpenOnToolUse: true }, updatedAt: 1
});

const VALID_FINAL_TEXT = `次に何をしますか？\n\n\`\`\`lilto-choices\n["差分を確認する","テストを実行する","ここで終了する"]\n\`\`\``;

function runtimeWithEvents(events, { captureChoiceGuidance } = {}) {
  const seenChoiceGuidance = [];
  const runtime = new AgentRuntime({
    authService: { getState: () => ({ phase: "authenticated" }), getApiKey: () => null },
    workspaceDir: "/w",
    createSession: async (options) => {
      seenChoiceGuidance.push(options.choiceGuidance === true);
      return {
        id: "thread-1",
        async runStreamed() {
          return { events: (async function* () { for (const e of events) yield e; })() };
        }
      };
    }
  });
  if (captureChoiceGuidance) captureChoiceGuidance.push(seenChoiceGuidance);
  return runtime;
}

test("persistent dialog turn: a valid trailing lilto-choices block on the final agent_message yields choices + displayText + responseId", async () => {
  const runtime = runtimeWithEvents([
    { type: "item.completed", item: { id: "m1", type: "agent_message", text: VALID_FINAL_TEXT } }
  ]);
  const result = await runtime.submitPrompt("hi", settingsFor(), { requestId: "r1", conversationId: "conv-A" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.choices, ["差分を確認する", "テストを実行する", "ここで終了する"]);
  assert.equal(result.displayText, "次に何をしますか？");
  assert.deepEqual(result.responseId, { conversationId: "conv-A", threadId: "thread-1", itemId: "m1" });
  assert.equal(result.text, VALID_FINAL_TEXT, "the raw stored text (with the block) is preserved in text");
});

test("persistent dialog turn: an invalid block (e.g. 5 choices) yields no choices, text unchanged", async () => {
  const invalidText = `次は？\n\n\`\`\`lilto-choices\n["a","b","c","d","e"]\n\`\`\``;
  const runtime = runtimeWithEvents([
    { type: "item.completed", item: { id: "m1", type: "agent_message", text: invalidText } }
  ]);
  const result = await runtime.submitPrompt("hi", settingsFor(), { requestId: "r1", conversationId: "conv-A" });
  assert.equal(result.ok, true);
  assert.equal(result.choices, undefined);
  assert.equal(result.displayText, undefined);
  assert.equal(result.text, invalidText);
});

test("a scheduler follow-up (freshContext, ephemeral auxiliary thread) never gets choices even with a valid block", async () => {
  const runtime = runtimeWithEvents([
    { type: "item.completed", item: { id: "m1", type: "agent_message", text: VALID_FINAL_TEXT } }
  ]);
  const result = await runtime.submitPrompt("以下はこの会話で発火した scheduler 通知です。 hi", settingsFor(), {
    requestId: "r1",
    conversationId: "conv-A",
    freshContext: true,
    ephemeralThread: true,
    serviceName: "lilto-background"
  });
  assert.equal(result.ok, true);
  assert.equal(result.choices, undefined);
});

test("Heartbeat mode never gets choices even with a valid block", async () => {
  const runtime = runtimeWithEvents([
    { type: "item.completed", item: { id: "m1", type: "agent_message", text: VALID_FINAL_TEXT } }
  ]);
  const result = await runtime.submitPrompt("hi", settingsFor(), {
    requestId: "r1",
    conversationId: "conv-A",
    freshContext: true,
    mode: "heartbeat"
  });
  assert.equal(result.ok, true);
  assert.equal(result.choices, undefined);
});

test("a persistent dialog turn with no conversationId (no hooks target) never gets choices", async () => {
  const runtime = runtimeWithEvents([
    { type: "item.completed", item: { id: "m1", type: "agent_message", text: VALID_FINAL_TEXT } }
  ]);
  const result = await runtime.submitPrompt("hi", settingsFor(), { requestId: "r1" });
  assert.equal(result.ok, true);
  assert.equal(result.choices, undefined);
});

test("choiceGuidance is passed to session creation for a persistent dialog turn, but not for a follow-up", async () => {
  const seen = [];
  const dialogRuntime = runtimeWithEvents([{ type: "item.completed", item: { id: "m1", type: "agent_message", text: "ok" } }], { captureChoiceGuidance: seen });
  await dialogRuntime.submitPrompt("hi", settingsFor(), { requestId: "r1", conversationId: "conv-A" });
  assert.deepEqual(seen[0], [true]);

  const seenFollowUp = [];
  const followUpRuntime = runtimeWithEvents([{ type: "item.completed", item: { id: "m1", type: "agent_message", text: "ok" } }], { captureChoiceGuidance: seenFollowUp });
  await followUpRuntime.submitPrompt("以下はこの会話で発火した scheduler 通知です。 hi", settingsFor(), {
    requestId: "r1", conversationId: "conv-A", freshContext: true, ephemeralThread: true, serviceName: "lilto-background"
  });
  assert.deepEqual(seenFollowUp[0], [false]);
});

test("when agent_message items carry an explicit phase, choices attach to the final_answer item, not merely the last one", async () => {
  const runtime = runtimeWithEvents([
    { type: "item.started", item: { id: "final", type: "agent_message", text: "", phase: "final_answer" } },
    { type: "item.completed", item: { id: "final", type: "agent_message", text: VALID_FINAL_TEXT, phase: "final_answer" } },
    { type: "item.completed", item: { id: "commentary", type: "agent_message", text: "作業を開始します。", phase: "commentary" } }
  ]);
  const result = await runtime.submitPrompt("hi", settingsFor(), { requestId: "r1", conversationId: "conv-A" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.choices, ["差分を確認する", "テストを実行する", "ここで終了する"]);
  assert.equal(result.responseId.itemId, "final");
});

test("when phases are provided but none is final_answer, no choices are attached even if the last item's text is a valid block", async () => {
  const runtime = runtimeWithEvents([
    { type: "item.completed", item: { id: "commentary", type: "agent_message", text: VALID_FINAL_TEXT, phase: "commentary" } }
  ]);
  const result = await runtime.submitPrompt("hi", settingsFor(), { requestId: "r1", conversationId: "conv-A" });
  assert.equal(result.ok, true);
  assert.equal(result.choices, undefined);
});
