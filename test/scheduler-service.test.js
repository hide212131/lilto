const test = require("node:test");
const assert = require("node:assert/strict");

const { SchedulerService } = require("../dist/main/scheduler.js");

test("SchedulerService は notification decision criteria を daemon payload と summary で正規化する", () => {
  const scheduler = new SchedulerService({
    logger: { info() {}, error() {} },
    userDataDir: "/tmp/lilto-test-scheduler-service",
    onNotification() {}
  });

  const daemonPayload = scheduler.toDaemonSchedule({
    title: "criteria test",
    kind: "one_shot",
    runAt: "2026-05-08T00:00:00.000Z",
    notification: {
      sessionId: "session-1",
      message: "done",
      followUpInstruction: "summarize",
      notificationDecisionCriteria: "notify only on errors"
    }
  });

  assert.equal(daemonPayload.notification.notification_decision_criteria, "notify only on errors");

  const normalized = scheduler.normalizeSummaryFields({
    id: "cron-1",
    kind: "one_shot",
    run_at: "2026-05-08T00:00:00.000Z",
    timezone: "UTC",
    session_id: "session-1",
    notification_message: "done",
    follow_up_instruction: "summarize",
    notification_decision_criteria: "notify only on errors",
    next_run_at: "2026-05-08T00:00:00.000Z"
  });

  assert.equal(normalized.notificationDecisionCriteria, "notify only on errors");
  assert.equal(normalized.followUpInstruction, "summarize");
  assert.equal(normalized.notificationMessage, "done");
});

test("SchedulerService は rebind の wire payload に id と session_id だけを送る", async () => {
  const scheduler = new SchedulerService({
    logger: { info() {}, error() {} },
    userDataDir: "/tmp/lilto-test-scheduler-service-rebind",
    onNotification() {}
  });

  let sentPayload = null;
  scheduler.process = {
    stdin: {
      write(line, callback) {
        sentPayload = JSON.parse(line);
        callback();
      }
    }
  };
  scheduler.readyPromise = Promise.resolve();

  const promise = scheduler.rebindSchedule("cron-1", "session-new");
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(sentPayload.cmd, "rebind");
  assert.equal(sentPayload.id, "cron-1");
  assert.equal(sentPayload.session_id, "session-new");
  assert.equal(Object.keys(sentPayload).sort().join(","), "cmd,id,request_id,session_id");

  scheduler.handleLine(JSON.stringify({
    type: "response",
    request_id: sentPayload.request_id,
    ok: true,
    result: {
      previous_session_id: "session-old",
      schedule: {
        id: "cron-1",
        kind: "cron",
        cron_expr: "0 0 9 * * *",
        timezone: "Asia/Tokyo",
        session_id: "session-new",
        notification_message: "done",
        next_run_at: "2026-05-09T00:00:00.000Z"
      }
    }
  }));

  const result = await promise;
  assert.equal(result.previousSessionId, "session-old");
  assert.equal(result.schedule.sessionId, "session-new");
  assert.equal(result.schedule.cronExpr, "0 0 9 * * *");
  assert.equal(result.schedule.nextRunAt, "2026-05-09T00:00:00.000Z");
});

test("SchedulerService は rebind の失敗を request_id付きの応答から reject する", async () => {
  const scheduler = new SchedulerService({
    logger: { info() {}, error() {} },
    userDataDir: "/tmp/lilto-test-scheduler-service-rebind-fail",
    onNotification() {}
  });

  let sentPayload = null;
  scheduler.process = {
    stdin: {
      write(line, callback) {
        sentPayload = JSON.parse(line);
        callback();
      }
    }
  };
  scheduler.readyPromise = Promise.resolve();

  const promise = scheduler.rebindSchedule("cron-missing", "session-new");
  await new Promise((resolve) => setImmediate(resolve));

  scheduler.handleLine(JSON.stringify({
    type: "response",
    request_id: sentPayload.request_id,
    ok: false,
    error: { message: "schedule not found: cron-missing" }
  }));

  await assert.rejects(promise, /schedule not found: cron-missing/);
});