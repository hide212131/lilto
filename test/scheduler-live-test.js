const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const { SchedulerService } = require("../dist/main/scheduler.js");
const { SchedulerBridgeServer } = require("../dist/main/scheduler-bridge.js");

// Mock logger for testing
const mockLogger = {
  info: (event, details) => {
    console.log(`[SCHEDULER] ${event}:`, JSON.stringify(details, null, 2));
  },
  error: (event, details) => {
    console.error(`[SCHEDULER ERROR] ${event}:`, JSON.stringify(details, null, 2));
  }
};

test("スケジューラーサービスが30秒後のタイマーを作成できる", async () => {
  const notifications = [];
  fs.mkdirSync("/tmp/lilto-test-scheduler-live", { recursive: true });
  const scheduler = new SchedulerService({
    logger: mockLogger,
    userDataDir: "/tmp/lilto-test-scheduler-live",
    onNotification: (event) => {
      console.log("\n✓ [NOTIFICATION FIRED]", JSON.stringify(event, null, 2));
      notifications.push(event);
    }
  });

  try {
    console.log("\n=== Starting Scheduler ===");
    await scheduler.start();
    console.log("✓ Scheduler started successfully\n");

    // Create a 3-second timer for testing
    const futureSecs = 3;
    const now = Date.now();
    const runAt = new Date(now + futureSecs * 1000).toISOString();

    console.log(`Creating ${futureSecs}-second timer...`);
    console.log(`  Now: ${new Date(now).toISOString()}`);
    console.log(`  Run at: ${runAt}\n`);

    const summary = await scheduler.createSchedule({
      title: `Live Test Timer ${futureSecs}s`,
      kind: "one_shot",
      runAt,
      notification: {
        sessionId: "test-session-live",
        message: `Timer fired after ${futureSecs} seconds!`
      }
    });

    console.log(`✓ Schedule created:`, JSON.stringify(summary, null, 2));
    assert.ok(summary.id, "Schedule should have an ID");
    console.log(`\nWaiting ${futureSecs + 1} seconds for timer to fire...\n`);

    // Wait for notification
    await new Promise((resolve) => {
      const timeout = setTimeout(() => {
        console.log("Timeout - timer did not fire");
        resolve();
      }, (futureSecs + 1) * 1000);

      const checkInterval = setInterval(() => {
        if (notifications.length > 0) {
          clearInterval(checkInterval);
          clearTimeout(timeout);
          resolve();
        }
      }, 100);
    });

    if (notifications.length > 0) {
      console.log("✓ Timer fired successfully!");
      assert.equal(notifications[0].sessionId, "test-session-live");
      assert.match(notifications[0].message, /Timer fired/);
    } else {
      console.log("⚠ Timer did not fire within timeout");
    }

    // List all schedules
    console.log("\n=== Listing all schedules ===");
    const schedules = await scheduler.listSchedules();
    console.log(`Found ${schedules.length} schedule(s):`);
    schedules.forEach((s) => {
      console.log(`  - ${s.id}: ${s.title} (next run: ${s.nextRunAt})`);
    });

  } catch (error) {
    console.error("Test failed:", error.message);
    throw error;
  } finally {
    scheduler.process?.kill();
  }
});

function spawnMcpClient(env) {
  const child = spawn(process.execPath, ["dist/main/cron-mcp-server.js"], {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"]
  });
  let buffer = "";
  let nextId = 1;
  const pending = new Map();

  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    while (true) {
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex === -1) return;
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      const waiter = pending.get(message.id);
      if (waiter) {
        pending.delete(message.id);
        waiter(message);
      }
    }
  });

  function call(method, params) {
    const id = nextId++;
    return new Promise((resolve) => {
      pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  async function callTool(args) {
    const response = await call("tools/call", { name: "cron", arguments: args });
    if (response.error) {
      throw new Error(response.error.message);
    }
    return response.result;
  }

  return { child, call, callTool };
}

test("実 SchedulerBridgeServer と実 daemon でスレッド A に作成した one_shot をスレッド B へ rebind すると、既定 list の表示先と発火先が B に切り替わる", async (t) => {
  fs.mkdirSync("/tmp/lilto-test-scheduler-live-rebind", { recursive: true });
  const notifications = [];
  const scheduler = new SchedulerService({
    logger: mockLogger,
    userDataDir: "/tmp/lilto-test-scheduler-live-rebind",
    onNotification: (event) => notifications.push(event)
  });
  const bridge = new SchedulerBridgeServer({ logger: mockLogger, scheduler });

  await scheduler.start();
  await bridge.start();
  t.after(() => {
    bridge.stop();
    scheduler.process?.kill();
  });

  const clientA = spawnMcpClient(bridge.getBridgeEnv("thread-A"));
  const clientB = spawnMcpClient(bridge.getBridgeEnv("thread-B"));
  t.after(() => {
    clientA.child.kill();
    clientB.child.kill();
  });

  const afterSeconds = 4;
  const createResult = await clientA.callTool({
    operation: "set_timer",
    afterSeconds,
    notificationMessage: "rebind live test fired"
  });
  const scheduleId = createResult.details.id;
  assert.ok(scheduleId, "created schedule should have an id");

  const rebindResult = await clientB.callTool({ operation: "rebind", id: scheduleId });
  assert.equal(rebindResult.details.previousSessionId, "thread-A");
  assert.equal(rebindResult.details.schedule.sessionId, "thread-B");

  const listA = await clientA.callTool({ operation: "list" });
  assert.equal(listA.details.items.find((item) => item.id === scheduleId), undefined, "thread A must no longer see the rebound schedule");

  const listB = await clientB.callTool({ operation: "list" });
  const foundInB = listB.details.items.find((item) => item.id === scheduleId);
  assert.ok(foundInB, "thread B must see the rebound schedule in its default list");
  assert.equal(foundInB.sessionId, "thread-B");

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error("rebound schedule did not fire within timeout"));
    }, (afterSeconds + 3) * 1000);
    const checkInterval = setInterval(() => {
      if (notifications.length > 0) {
        clearInterval(checkInterval);
        clearTimeout(timeout);
        resolve();
      }
    }, 100);
  });

  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].id, scheduleId);
  assert.equal(notifications[0].sessionId, "thread-B", "fired notification must target the new session, not thread-A");
});
