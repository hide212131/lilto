const test = require("node:test");
const assert = require("node:assert/strict");

const { createCronTool } = require("../dist/main/cron-tool.js");

function createCtx(sessionId = "agent-session-1") {
  return {
    sessionManager: {
      getSessionId() {
        return sessionId;
      }
    }
  };
}

function createSchedulerDouble() {
  let received = null;
  return {
    get received() {
      return received;
    },
    scheduler: {
      async start() {},
      async createSchedule(input) {
        received = input;
        return {
          id: "cron-1",
          title: input.title,
          kind: input.kind,
          runAt: input.runAt,
          cronExpr: input.cronExpr,
          timezone: input.timezone ?? "Asia/Tokyo",
          sessionId: input.notification.sessionId,
          notificationMessage: input.notification.message,
          notificationDecisionCriteria: input.notification.notificationDecisionCriteria
        };
      },
      async listSchedules() { return []; },
      async updateSchedule(id, input) {
        received = { id, ...input };
        return {
          id,
          title: input.title,
          kind: input.kind,
          runAt: input.runAt,
          cronExpr: input.cronExpr,
          timezone: input.timezone ?? "Asia/Tokyo",
          sessionId: input.notification.sessionId,
          notificationMessage: input.notification.message,
          notificationDecisionCriteria: input.notification.notificationDecisionCriteria
        };
      },
      async deleteSchedule() { throw new Error("not used"); }
    }
  };
}

test("cron tool set_timer は現在の agent sessionId を通知先に使う", async () => {
  const schedulerDouble = createSchedulerDouble();
  const tool = await createCronTool({
    scheduler: schedulerDouble.scheduler,
    logger: { info() {}, error() {} }
  });

  const before = Date.now();
  const result = await tool.execute("call-1", {
    operation: "set_timer",
    title: "3分タイマー",
    afterSeconds: 180,
    notificationMessage: "3分たちました。",
    followUpInstruction: "alpha.co.jp を開きます",
    notificationDecisionCriteria: "結果に問題がある時だけ通知する"
  }, undefined, undefined, createCtx("session-xyz"));
  const after = Date.now();

  assert.equal(schedulerDouble.received.notification.sessionId, "session-xyz");
  assert.equal(schedulerDouble.received.notification.message, "3分たちました。");
  assert.equal(schedulerDouble.received.notification.followUpInstruction, "alpha.co.jp を開きます");
  assert.equal(schedulerDouble.received.notification.notificationDecisionCriteria, "結果に問題がある時だけ通知する");
  const runAtMs = Date.parse(schedulerDouble.received.runAt);
  assert.ok(Number.isFinite(runAtMs));
  assert.ok(runAtMs >= before + 179000);
  assert.ok(runAtMs <= after + 181000);
  assert.match(result.content[0].text, /Created schedule/);
});

test("cron tool set_daily_reminder は hour/minute から日次 cron を生成する", async () => {
  const schedulerDouble = createSchedulerDouble();
  const tool = await createCronTool({
    scheduler: schedulerDouble.scheduler,
    logger: { info() {}, error() {} }
  });

  await tool.execute("call-2", {
    operation: "set_daily_reminder",
    title: "朝会",
    hour: 9,
    minute: 30,
    timezone: "Asia/Tokyo",
    notificationMessage: "朝会です。"
  }, undefined, undefined, createCtx("session-a"));

  assert.equal(schedulerDouble.received.kind, "cron");
  assert.equal(schedulerDouble.received.cronExpr, "0 30 9 * * *");
  assert.equal(schedulerDouble.received.timezone, "Asia/Tokyo");
  assert.equal(schedulerDouble.received.notification.sessionId, "session-a");
  assert.equal(schedulerDouble.received.notification.notificationDecisionCriteria, undefined);
});

test("cron tool set_reminder_at は date/time/timezone から RFC3339 を組み立てる", async () => {
  const schedulerDouble = createSchedulerDouble();
  const tool = await createCronTool({
    scheduler: schedulerDouble.scheduler,
    logger: { info() {}, error() {} }
  });

  await tool.execute("call-3", {
    operation: "set_reminder_at",
    title: "病院",
    date: "2026-03-10",
    time: "09:15",
    timezone: "Asia/Tokyo",
    notificationMessage: "病院の時間です。"
  }, undefined, undefined, createCtx("session-b"));

  assert.equal(schedulerDouble.received.kind, "one_shot");
  assert.equal(schedulerDouble.received.runAt, "2026-03-10T09:15:00+09:00");
  assert.equal(schedulerDouble.received.notification.sessionId, "session-b");
  assert.equal(schedulerDouble.received.notification.notificationDecisionCriteria, undefined);
});

test("cron tool create は低水準 API をフォールバックとして残す", async () => {
  const schedulerDouble = createSchedulerDouble();
  const tool = await createCronTool({
    scheduler: schedulerDouble.scheduler,
    logger: { info() {}, error() {} }
  });

  await tool.execute("call-4", {
    operation: "create",
    title: "複雑な繰り返し",
    kind: "cron",
    cronExpr: "0 15 10 * * 1-5",
    timezone: "Asia/Tokyo",
    notificationDecisionCriteria: "エラーや差分がある時だけ通知する"
  }, undefined, undefined, createCtx("session-c"));

  assert.equal(schedulerDouble.received.kind, "cron");
  assert.equal(schedulerDouble.received.cronExpr, "0 15 10 * * 1-5");
  assert.equal(schedulerDouble.received.notification.sessionId, "session-c");
  assert.equal(schedulerDouble.received.notification.notificationDecisionCriteria, "エラーや差分がある時だけ通知する");
});

test("cron tool create は 5 field cron を 6 field へ正規化する", async () => {
  const schedulerDouble = createSchedulerDouble();
  const tool = await createCronTool({
    scheduler: schedulerDouble.scheduler,
    logger: { info() {}, error() {} }
  });

  await tool.execute("call-4b", {
    operation: "create",
    title: "毎分こんちは",
    kind: "cron",
    cronExpr: "*/1 * * * *",
    timezone: "Asia/Tokyo"
  }, undefined, undefined, createCtx("session-d"));

  assert.equal(schedulerDouble.received.kind, "cron");
  assert.equal(schedulerDouble.received.cronExpr, "0 */1 * * * *");
  assert.equal(schedulerDouble.received.notification.sessionId, "session-d");
});

test("cron tool list はデフォルトで現在 session の予定だけ返す", async () => {
  const tool = await createCronTool({
    scheduler: {
      async start() {},
      async createSchedule() { throw new Error("not used"); },
      async listSchedules() {
        return [
          {
            id: "mine",
            kind: "one_shot",
            runAt: "2026-03-08T12:03:00Z",
            timezone: "UTC",
            sessionId: "session-a",
            notificationMessage: "mine"
          },
          {
            id: "other",
            kind: "one_shot",
            runAt: "2026-03-08T12:04:00Z",
            timezone: "UTC",
            sessionId: "session-b",
            notificationMessage: "other"
          }
        ];
      },
      async updateSchedule() { throw new Error("not used"); },
      async deleteSchedule() { throw new Error("not used"); }
    },
    logger: { info() {}, error() {} }
  });

  const result = await tool.execute("call-5", { operation: "list" }, undefined, undefined, createCtx("session-a"));
  assert.match(result.content[0].text, /mine/);
  assert.doesNotMatch(result.content[0].text, /other/);
  assert.equal(result.details.items.length, 1);
});

function createRebindSchedulerDouble(initialItems) {
  const items = new Map(initialItems.map((item) => [item.id, { ...item }]));
  const calls = { list: 0, rebind: [], create: 0, update: 0, delete: 0 };
  return {
    calls,
    items,
    scheduler: {
      async start() {},
      async createSchedule() {
        calls.create += 1;
        throw new Error("create should not be called by rebind");
      },
      async listSchedules() {
        calls.list += 1;
        return Array.from(items.values()).map((item) => ({ ...item }));
      },
      async updateSchedule() {
        calls.update += 1;
        throw new Error("update should not be called by rebind");
      },
      async deleteSchedule() {
        calls.delete += 1;
        throw new Error("delete should not be called by rebind");
      },
      async rebindSchedule(id, sessionId) {
        calls.rebind.push({ id, sessionId });
        const existing = items.get(id);
        if (!existing) {
          throw new Error(`schedule not found: ${id}`);
        }
        if (existing.kind === "one_shot" && Date.parse(existing.runAt) <= Date.now()) {
          throw new Error(`one_shot schedule is due or has fired: ${id}`);
        }
        const previousSessionId = existing.sessionId;
        existing.sessionId = sessionId;
        const schedule = { ...existing };
        return { previousSessionId, schedule };
      }
    }
  };
}

test("cron tool の公開スキーマは rebind の enum/id説明/description を含む", async () => {
  const tool = await createCronTool({
    scheduler: { async start() {} },
    logger: { info() {}, error() {} }
  });

  assert.deepEqual(tool.parameters.properties.operation.enum, [
    "set_timer",
    "set_reminder_at",
    "set_daily_reminder",
    "create",
    "list",
    "update",
    "delete",
    "rebind"
  ]);
  assert.match(tool.parameters.properties.operation.description, /rebind/);
  assert.match(tool.parameters.properties.id.description, /rebind/);
  assert.match(tool.description, /rebind/);
});

test("cron tool rebind は別セッションの one_shot を現在のセッションへ付け替え、create/update/delete を呼ばない", async () => {
  const before = {
    id: "cron-one-shot-1",
    title: "病院の予約 ",
    kind: "one_shot",
    runAt: "2027-05-08T00:00:00.000Z",
    timezone: "Asia/Tokyo",
    sessionId: "session-old",
    notificationMessage: "病院の時間です。 ",
    followUpInstruction: "カルテを開く",
    notificationDecisionCriteria: "受付が終わっていない時だけ通知する",
    nextRunAt: "2027-05-08T00:00:00.000Z"
  };
  const double = createRebindSchedulerDouble([before]);
  const tool = await createCronTool({ scheduler: double.scheduler, logger: { info() {}, error() {} } });

  const result = await tool.execute(
    "call-rebind-1",
    { operation: "rebind", id: "cron-one-shot-1" },
    undefined,
    undefined,
    createCtx("session-new")
  );

  assert.deepEqual(double.calls.rebind, [{ id: "cron-one-shot-1", sessionId: "session-new" }]);
  assert.equal(double.calls.create, 0);
  assert.equal(double.calls.update, 0);
  assert.equal(double.calls.delete, 0);
  assert.equal(result.details.previousSessionId, "session-old");
  assert.deepEqual(result.details.schedule, { ...before, sessionId: "session-new" });
  assert.match(result.content[0].text, /Rebound schedule cron-one-shot-1 from session session-old to current session session-new\./);

  const relisted = await double.scheduler.listSchedules();
  assert.deepEqual(relisted[0], { ...before, sessionId: "session-new" });
});

test("cron tool rebind は別セッションの cron を現在のセッションへ付け替える（未設定フィールドと空文字を保持）", async () => {
  const before = {
    id: "cron-recurring-1",
    kind: "cron",
    cronExpr: "0 30 9 * * *",
    timezone: "UTC",
    sessionId: "session-old",
    notificationMessage: "",
    nextRunAt: "2027-05-09T09:30:00.000Z"
  };
  const double = createRebindSchedulerDouble([before]);
  const tool = await createCronTool({ scheduler: double.scheduler, logger: { info() {}, error() {} } });

  const result = await tool.execute(
    "call-rebind-2",
    { operation: "rebind", id: "cron-recurring-1" },
    undefined,
    undefined,
    createCtx("session-new")
  );

  assert.deepEqual(result.details.schedule, { ...before, sessionId: "session-new" });

  const allScope = await tool.execute("call-rebind-2-list", { operation: "list", scope: "all" }, undefined, undefined, createCtx("session-new"));
  assert.equal(allScope.details.items.length, 1);
  assert.equal(allScope.details.items[0].id, "cron-recurring-1");
});

test("cron tool rebind は冪等成功で専用メソッドの確認のみ行い、状態の書き込みは発生しない", async () => {
  const before = {
    id: "cron-1",
    kind: "cron",
    cronExpr: "0 0 9 * * *",
    timezone: "Asia/Tokyo",
    sessionId: "session-same",
    notificationMessage: "既定の通知"
  };
  const double = createRebindSchedulerDouble([before]);
  const tool = await createCronTool({ scheduler: double.scheduler, logger: { info() {}, error() {} } });

  const result = await tool.execute(
    "call-rebind-3",
    { operation: "rebind", id: "cron-1" },
    undefined,
    undefined,
    createCtx("session-same")
  );

  assert.equal(double.calls.rebind.length, 1);
  assert.equal(double.calls.create + double.calls.update + double.calls.delete, 0);
  assert.match(result.content[0].text, /Schedule cron-1 is already bound to current session session-same\./);
  assert.equal(result.details.previousSessionId, "session-same");
  assert.equal(result.details.schedule.sessionId, "session-same");
});

test("cron tool rebind は id 欠落・空白・余分なキーを明示エラーにし、一覧も更新も呼ばない", async () => {
  const double = createRebindSchedulerDouble([
    { id: "cron-1", kind: "cron", cronExpr: "0 0 9 * * *", timezone: "Asia/Tokyo", sessionId: "session-old", notificationMessage: "m" }
  ]);
  const tool = await createCronTool({ scheduler: double.scheduler, logger: { info() {}, error() {} } });

  await assert.rejects(
    tool.execute("call-rebind-4a", { operation: "rebind" }, undefined, undefined, createCtx("session-new")),
    /rebind operation requires a non-empty schedule id/
  );
  await assert.rejects(
    tool.execute("call-rebind-4b", { operation: "rebind", id: "   " }, undefined, undefined, createCtx("session-new")),
    /rebind operation requires a non-empty schedule id/
  );
  await assert.rejects(
    tool.execute("call-rebind-4c", { operation: "rebind", id: "cron-1", scope: "all" }, undefined, undefined, createCtx("session-new")),
    /rebind operation accepts only operation and id/
  );

  assert.equal(double.calls.list, 0);
  assert.equal(double.calls.rebind.length, 0);
});

test("cron tool rebind は対象なし・Heartbeat・期限到達済みを明示エラーで処理し、無効な one-shot を再有効化しない", async () => {
  const pastOneShot = {
    id: "cron-past",
    kind: "one_shot",
    runAt: "2020-01-01T00:00:00.000Z",
    timezone: "UTC",
    sessionId: "session-old",
    notificationMessage: "m"
  };
  const double = createRebindSchedulerDouble([pastOneShot]);
  const tool = await createCronTool({ scheduler: double.scheduler, logger: { info() {}, error() {} } });

  await assert.rejects(
    tool.execute("call-rebind-5a", { operation: "rebind", id: "does-not-exist" }, undefined, undefined, createCtx("session-new")),
    /Schedule not found: does-not-exist\./
  );
  assert.equal(double.calls.rebind.length, 0);

  const listCountBeforeHeartbeat = double.calls.list;
  await assert.rejects(
    tool.execute(
      "call-rebind-5b",
      { operation: "rebind", id: "lilto:heartbeat-assistant" },
      undefined,
      undefined,
      createCtx("session-new")
    ),
    /Cannot rebind the internal Heartbeat schedule: lilto:heartbeat-assistant\./
  );
  assert.equal(double.calls.list, listCountBeforeHeartbeat, "heartbeat is rejected before listing");
  assert.equal(double.calls.rebind.length, 0);

  await assert.rejects(
    tool.execute("call-rebind-5c", { operation: "rebind", id: "cron-past" }, undefined, undefined, createCtx("session-new")),
    /Cannot rebind a one-shot schedule that is due or has fired: cron-past\./
  );
  assert.equal(double.items.get("cron-past").sessionId, "session-old", "disabled/due one-shot must not be rebound");
});
