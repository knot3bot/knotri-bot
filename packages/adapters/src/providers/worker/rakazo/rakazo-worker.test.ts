import { conformanceMessage, workerConformance } from "@rakazo/knotri";
import { describe, expect, it } from "vitest";
import { createRakazoWorker } from "./rakazo-worker.js";

type Call = { url: string; init: RequestInit };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubFetch(handler: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const call = { url: String(input), init };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const completedRun = {
  task_id: "sandbox-1",
  status: "completed",
  started_at: "2026-01-01T00:00:01.000Z",
  finished_at: "2026-01-01T00:00:09.000Z",
  output_text: "Example Domain",
  logs: [
    { at: "2026-01-01T00:00:02.000Z", action: "navigate", step_id: "s1" },
    { at: "2026-01-01T00:00:03.000Z", action: "extract", step_id: "s2" },
  ],
};

describe("rakazo worker", () => {
  it("posts the translated task and returns a reference to it", async () => {
    const { fetchImpl, calls } = stubFetch(() => json({ task_id: "sandbox-1" }));
    const worker = createRakazoWorker({
      nodeId: "pool-1",
      baseUrl: "http://executor.test/api",
      fetchImpl,
      token: "secret-token",
    });

    const ref = await worker.dispatch(conformanceMessage());

    expect(ref.handle).toBe("sandbox-1");
    expect(ref.nodeId).toBe("pool-1");
    expect(calls[0]?.url).toBe("http://executor.test/api/tasks");
    expect(calls[0]?.init.method).toBe("POST");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer secret-token");
    const body = JSON.parse(String(calls[0]?.init.body));
    expect(body.plan[1].depends_on).toEqual(["s1"]);
  });

  it("turns a finished run into evidence the kernel can verify", async () => {
    const { fetchImpl } = stubFetch((call) =>
      call.url.endsWith("/tasks/sandbox-1") ? json(completedRun) : json({ task_id: "sandbox-1" }),
    );
    const worker = createRakazoWorker({
      nodeId: "pool-1",
      baseUrl: "http://executor.test/api",
      fetchImpl,
    });

    const message = conformanceMessage();
    const ref = await worker.dispatch(message);
    const events = await worker.poll(ref);

    expect(events).toHaveLength(1);
    const event = events[0];
    expect(event?.kind).toBe("completed");
    if (event?.kind !== "completed") return;
    expect(event.bundle.dispatchId).toBe(message.msgId);
    expect(event.bundle.status).toBe("completed");
    expect(event.bundle.artifact.actionLog).toHaveLength(2);
  });

  it("reports an approval wait with the executor's approval id", async () => {
    const { fetchImpl } = stubFetch((call) =>
      call.url.endsWith("/tasks/sandbox-1")
        ? json({
            task_id: "sandbox-1",
            status: "awaiting_approval",
            approval: { id: "ap-7", reason: "即将提交表单" },
          })
        : json({ task_id: "sandbox-1" }),
    );
    const worker = createRakazoWorker({
      nodeId: "pool-1",
      baseUrl: "http://executor.test/api",
      fetchImpl,
    });

    const ref = await worker.dispatch(conformanceMessage({ msgId: "kt-approval" }));
    const [event] = await worker.poll(ref);

    expect(event).toEqual({
      kind: "awaiting_human",
      approvalId: "ap-7",
      reason: "即将提交表单",
    });
  });

  it("reports a failed run instead of producing evidence", async () => {
    const { fetchImpl } = stubFetch((call) =>
      call.url.endsWith("/tasks/sandbox-1")
        ? json({ task_id: "sandbox-1", status: "timeout", error: "deadline exceeded" })
        : json({ task_id: "sandbox-1" }),
    );
    const worker = createRakazoWorker({
      nodeId: "pool-1",
      baseUrl: "http://executor.test/api",
      fetchImpl,
    });

    const ref = await worker.dispatch(conformanceMessage({ msgId: "kt-timeout" }));
    expect(await worker.poll(ref)).toEqual([{ kind: "failed", reason: "deadline exceeded" }]);
  });

  it("treats a vanished task as nothing to report yet", async () => {
    const { fetchImpl } = stubFetch((call) =>
      call.url.endsWith("/tasks/sandbox-1")
        ? json({ error: "gone" }, 404)
        : json({ task_id: "sandbox-1" }),
    );
    const worker = createRakazoWorker({
      nodeId: "pool-1",
      baseUrl: "http://executor.test/api",
      fetchImpl,
    });

    const ref = await worker.dispatch(conformanceMessage({ msgId: "kt-gone" }));
    expect(await worker.poll(ref)).toEqual([]);
  });

  it("refuses a dispatch the executor accepted without an id", async () => {
    const { fetchImpl } = stubFetch(() => json({}));
    const worker = createRakazoWorker({
      nodeId: "pool-1",
      baseUrl: "http://executor.test/api",
      fetchImpl,
    });

    await expect(worker.dispatch(conformanceMessage())).rejects.toThrow("no task id");
  });

  it("sends an approval decision back to the executor", async () => {
    const { fetchImpl, calls } = stubFetch((call) =>
      call.init.method === "POST" && call.url.endsWith("/tasks")
        ? json({ task_id: "sandbox-1" })
        : json({ ok: true }),
    );
    const worker = createRakazoWorker({
      nodeId: "pool-1",
      baseUrl: "http://executor.test/api",
      fetchImpl,
    });

    const ref = await worker.dispatch(conformanceMessage());
    await worker.resolveApproval?.(ref, "ap-7", { traceId: "harmony", decision: "deny" });

    const approvalCall = calls.at(-1);
    expect(approvalCall?.url).toBe("http://executor.test/api/tasks/sandbox-1/approvals/ap-7");
    expect(JSON.parse(String(approvalCall?.init.body))).toEqual({ decision: "deny" });
  });

  it("survives a second cancel of the same task", async () => {
    const { fetchImpl, calls } = stubFetch((call) =>
      call.init.method === "POST" && call.url.endsWith("/tasks")
        ? json({ task_id: "sandbox-1" })
        : json({ ok: true }),
    );
    const worker = createRakazoWorker({
      nodeId: "pool-1",
      baseUrl: "http://executor.test/api",
      fetchImpl,
    });

    const ref = await worker.dispatch(conformanceMessage());
    await worker.cancel(ref);
    await worker.cancel(ref);

    expect(calls.filter((call) => call.url.endsWith("/cancel"))).toHaveLength(2);
  });

  describe("conformance", () => {
    const { fetchImpl } = stubFetch((call) => {
      if (call.url.endsWith("/cancel")) return json({ ok: true });
      if (call.init.method === "POST" && call.url.endsWith("/tasks")) {
        return json({ task_id: "sandbox-1" });
      }
      if (call.url.includes("/approvals/")) return json({ ok: true });
      return json(completedRun);
    });
    const worker = createRakazoWorker({
      nodeId: "pool-1",
      baseUrl: "http://executor.test/api",
      fetchImpl,
    });

    for (const entry of workerConformance(worker)) {
      it(entry.name, async () => {
        await entry.run();
      });
    }
  });
});
