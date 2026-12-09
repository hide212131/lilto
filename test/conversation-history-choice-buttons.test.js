const test = require("node:test");
const assert = require("node:assert/strict");
const { ConversationHistoryService } = require("../dist/main/conversation-history.js");

const user = (id, text) => ({ id, type: "userMessage", content: [{ text }] });
const agent = (id, text) => ({ id, type: "agentMessage", text });

const VALID_FINAL_TEXT = `次に何をしますか？\n\n\`\`\`lilto-choices\n["差分を確認する","テストを実行する","ここで終了する"]\n\`\`\``;

async function readHistory(turns) {
  const service = new ConversationHistoryService({ workspaceDir: "/w" });
  service.createClient = async () => ({
    request: async (method) => method === "thread/turns/list"
      ? { data: [...turns].reverse(), nextCursor: null, backwardsCursor: null }
      : { thread: { id: "t", createdAt: 1700000000, startedAt: 1700000000 } },
    close: () => {}
  });
  const history = await service.readConversation("t");
  return history.messages;
}

test("the final assistant item of a completed turn with a valid lilto-choices block gets read-only choiceButtons", async () => {
  const turns = [
    { id: "turn-1", startedAt: 1700000000, completedAt: 1700000001, items: [user("u1", "次は？"), agent("a1", VALID_FINAL_TEXT)] }
  ];
  const messages = await readHistory(turns);
  const assistant = messages.find((m) => m.id === "a1");
  assert.ok(assistant.choiceButtons);
  assert.equal(assistant.choiceButtons.displayText, "次に何をしますか？");
  assert.deepEqual(assistant.choiceButtons.choices, ["差分を確認する", "テストを実行する", "ここで終了する"]);
  // The stored text is never mutated: it still carries the raw block.
  assert.equal(assistant.text, VALID_FINAL_TEXT);
});

test("an earlier (non-final) assistant item in the same turn never gets choiceButtons, even with a valid-looking block", async () => {
  const turns = [
    { id: "turn-1", startedAt: 1700000000, completedAt: 1700000001, items: [
      user("u1", "次は？"),
      agent("commentary", VALID_FINAL_TEXT),
      agent("final", "普通の回答です。")
    ] }
  ];
  const messages = await readHistory(turns);
  assert.equal(messages.find((m) => m.id === "commentary").choiceButtons, undefined);
  assert.equal(messages.find((m) => m.id === "final").choiceButtons, undefined);
});

test("an invalid block on the final item is left as plain text with no choiceButtons", async () => {
  const invalidText = `次は？\n\n\`\`\`lilto-choices\n["a"]\n\`\`\``;
  const turns = [
    { id: "turn-1", startedAt: 1700000000, completedAt: 1700000001, items: [user("u1", "次は？"), agent("a1", invalidText)] }
  ];
  const messages = await readHistory(turns);
  const assistant = messages.find((m) => m.id === "a1");
  assert.equal(assistant.choiceButtons, undefined);
  assert.equal(assistant.text, invalidText);
});

test("each turn's own final item is evaluated independently", async () => {
  const turns = [
    { id: "turn-1", startedAt: 1700000000, completedAt: 1700000001, items: [user("u1", "1つ目"), agent("a1", VALID_FINAL_TEXT)] },
    { id: "turn-2", startedAt: 1700000002, completedAt: 1700000003, items: [user("u2", "2つ目"), agent("a2", "通常の回答")] }
  ];
  const messages = await readHistory(turns);
  assert.ok(messages.find((m) => m.id === "a1").choiceButtons);
  assert.equal(messages.find((m) => m.id === "a2").choiceButtons, undefined);
});
