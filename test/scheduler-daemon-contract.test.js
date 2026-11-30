const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

test("scheduler-daemon は disabled row と同じ id の create を再有効化できる", () => {
  const content = fs.readFileSync("native/scheduler-daemon/src/main.rs", "utf8");
  assert.match(content, /ON CONFLICT\(id\) DO UPDATE SET/);
  assert.match(content, /enabled = 1/);
  assert.match(content, /SELECT EXISTS\(SELECT 1 FROM schedules WHERE id = \?1\)/);
});

test("scheduler-daemon は notification decision criteria を notification payload と summary へ含める", () => {
  const content = fs.readFileSync("native/scheduler-daemon/src/main.rs", "utf8");
  assert.match(content, /notification_decision_criteria: Option<String>/);
  assert.match(content, /notification_decision_criteria: record\.notification\.notification_decision_criteria\.clone\(\)/);
});

test("scheduler-daemon は rebind コマンドを持ち、ジョブを保持したまま通知先 session_id だけを更新する", () => {
  const content = fs.readFileSync("native/scheduler-daemon/src/main.rs", "utf8");
  assert.match(content, /Rebind\s*\{\s*request_id: String,\s*id: String,\s*session_id: String,?\s*\}/);
  assert.match(content, /async fn rebind_schedule/);
  assert.match(content, /fn update_notification_session/);
  assert.match(content, /UPDATE schedules SET notification_json = \?1 WHERE id = \?2 AND enabled = 1/);
  assert.match(content, /map\.insert\("session_id"\.to_string\(\), Value::String\(session_id\.to_string\(\)\)\)/);
});

test("scheduler-daemon の rebind は request_id 付きの失敗応答を返す", () => {
  const content = fs.readFileSync("native/scheduler-daemon/src/main.rs", "utf8");
  assert.match(
    content,
    /Command::Rebind\s*\{[\s\S]*?\}\s*=>\s*match rebind_schedule\(state, &id, &session_id\)\.await\s*\{[\s\S]*?"ok": false,[\s\S]*?"error": \{ "message": format!\("\{:#\}", error\) \}/
  );
});

test("scheduler-daemon の rebind は発火済み one-shot を再有効化しない", () => {
  const content = fs.readFileSync("native/scheduler-daemon/src/main.rs", "utf8");
  assert.match(content, /if guard\.consumed \{\s*return Err\(anyhow!\("one_shot schedule is due or has fired: \{\}", id\)\);\s*\}/);
});