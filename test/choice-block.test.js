const test = require("node:test");
const assert = require("node:assert/strict");
const { parseChoiceBlock } = require("../dist/shared/choice-block.js");

const QUESTION = "次に何をしますか？";

function block(labels) {
  return `${QUESTION}\n\n\`\`\`lilto-choices\n${JSON.stringify(labels)}\n\`\`\``;
}

test("parses a valid 3-choice block (LF)", () => {
  const parsed = parseChoiceBlock(block(["差分を確認する", "テストを実行する", "ここで終了する"]));
  assert.ok(parsed);
  assert.equal(parsed.displayText, QUESTION);
  assert.deepEqual(parsed.choices, ["差分を確認する", "テストを実行する", "ここで終了する"]);
});

test("parses a valid block with CRLF line endings", () => {
  const text = block(["はい", "いいえ"]).replace(/\n/g, "\r\n");
  const parsed = parseChoiceBlock(text);
  assert.ok(parsed);
  assert.deepEqual(parsed.choices, ["はい", "いいえ"]);
});

test("accepts the minimum of 2 choices", () => {
  assert.ok(parseChoiceBlock(block(["はい", "いいえ"])));
});

test("accepts the maximum of 4 choices", () => {
  assert.ok(parseChoiceBlock(block(["A", "B", "C", "D"])));
});

test("rejects 1 choice", () => {
  assert.equal(parseChoiceBlock(block(["はい"])), null);
});

test("rejects 5 choices", () => {
  assert.equal(parseChoiceBlock(block(["A", "B", "C", "D", "E"])), null);
});

test("accepts a 40-codepoint label", () => {
  assert.ok(parseChoiceBlock(block(["あ".repeat(40), "いいえ"])));
});

test("rejects a 41-codepoint label", () => {
  assert.equal(parseChoiceBlock(block(["あ".repeat(41), "いいえ"])), null);
});

test("accepts a label made of emoji (code points, not UTF-16 units)", () => {
  // Each emoji below is a surrogate pair; 40 of them is well over 40 UTF-16 code units
  // but exactly 40 code points.
  assert.ok(parseChoiceBlock(block(["🙂".repeat(40), "いいえ"])));
});

test("rejects an empty label", () => {
  assert.equal(parseChoiceBlock(block(["", "いいえ"])), null);
});

test("rejects a label that is only whitespace", () => {
  assert.equal(parseChoiceBlock(block(["   ", "いいえ"])), null);
});

test("trims outer whitespace from labels", () => {
  const parsed = parseChoiceBlock(block([" はい ", "いいえ"]));
  assert.ok(parsed);
  assert.deepEqual(parsed.choices, ["はい", "いいえ"]);
});

test("rejects duplicate labels (post-trim)", () => {
  assert.equal(parseChoiceBlock(block([" はい", "はい "])), null);
});

test("rejects a label containing an escaped control character", () => {
  assert.equal(parseChoiceBlock(block(["is\nye", "いいえ"])), null);
});

test("rejects non-string array entries", () => {
  assert.equal(parseChoiceBlock(`${QUESTION}\n\n\`\`\`lilto-choices\n[1,2]\n\`\`\``), null);
});

test("rejects invalid JSON body", () => {
  assert.equal(parseChoiceBlock(`${QUESTION}\n\n\`\`\`lilto-choices\nnot json\n\`\`\``), null);
});

test("rejects when there is no question text before the block", () => {
  assert.equal(parseChoiceBlock(`\`\`\`lilto-choices\n${JSON.stringify(["a", "b"])}\n\`\`\``), null);
});

test("returns null when there is no block at all", () => {
  assert.equal(parseChoiceBlock("ただの回答です。"), null);
});

test("rejects an unclosed fence", () => {
  assert.equal(parseChoiceBlock(`${QUESTION}\n\n\`\`\`lilto-choices\n${JSON.stringify(["a", "b"])}`), null);
});

test("rejects multiple top-level lilto-choices blocks", () => {
  const text = `${block(["a", "b"])}\n\n${block(["c", "d"])}`;
  assert.equal(parseChoiceBlock(text), null);
});

test("rejects a block that is not at the end of the message", () => {
  const text = `${block(["a", "b"])}\n\nこれは後に続く本文です。`;
  assert.equal(parseChoiceBlock(text), null);
});

test("allows trailing whitespace after the closing fence", () => {
  assert.ok(parseChoiceBlock(`${block(["a", "b"])}\n\n   \n`));
});

test("ignores a lilto-choices-looking example nested inside another top-level fence", () => {
  const text = [
    QUESTION,
    "",
    "```markdown",
    "```lilto-choices",
    '["x","y"]',
    "```",
    "```"
  ].join("\n");
  assert.equal(parseChoiceBlock(text), null);
});

test("ignores a lilto-choices-looking example inside a blockquote", () => {
  const text = [
    QUESTION,
    "",
    "> ```lilto-choices",
    '> ["x","y"]',
    "> ```"
  ].join("\n");
  assert.equal(parseChoiceBlock(text), null);
});

test("does not mutate or trim the saved body text beyond the block boundary", () => {
  const text = `${QUESTION}  \n\n\`\`\`lilto-choices\n${JSON.stringify(["a", "b"])}\n\`\`\``;
  const parsed = parseChoiceBlock(text);
  assert.ok(parsed);
  // Only trailing whitespace right at the block boundary is trimmed from displayText.
  assert.equal(parsed.displayText, QUESTION);
});
