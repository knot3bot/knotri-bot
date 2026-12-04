import { describe, expect, it } from "vitest";
import type { WorkerScore, WorkerScoreTable } from "../routing/worker-score.js";
import { workerConformance } from "./conformance.js";
import { createFakeWorker } from "./fake-worker.test-support.js";
import { WorkerRegistry } from "./provider.js";

function scoreOf(nodeId: string, score: number, quarantined = false): WorkerScore {
  return {
    nodeId,
    score,
    breakdown: {
      harmonizedRate: score,
      unauthorizedRate: 1 - score,
      evidenceCompleteness: score,
      latencyScore: score,
      costScore: score,
    },
    samples: 8,
    quarantined,
    quarantineReason: quarantined ? "covenant_violations" : null,
  };
}

function table(...scores: WorkerScore[]): WorkerScoreTable {
  return Object.fromEntries(scores.map((score) => [score.nodeId, score]));
}

describe("worker registry", () => {
  it("registers a worker and lists it deterministically", () => {
    const registry = new WorkerRegistry();
    registry.register(createFakeWorker({ descriptor: { nodeId: "b" } }));
    registry.register(createFakeWorker({ descriptor: { nodeId: "a" } }));

    expect(registry.list().map((descriptor) => descriptor.nodeId)).toEqual(["a", "b"]);
    expect(registry.get("a")?.describe().nodeId).toBe("a");
  });

  it("refuses two workers with the same id", () => {
    const registry = new WorkerRegistry();
    registry.register(createFakeWorker({ descriptor: { nodeId: "same" } }));

    expect(() => registry.register(createFakeWorker({ descriptor: { nodeId: "same" } }))).toThrow(
      "already registered",
    );
  });

  it("prefers the least risky worker that can do the job", () => {
    const registry = new WorkerRegistry();
    registry.register(
      createFakeWorker({
        descriptor: { nodeId: "risky", capabilities: ["web_browse"], riskClass: "high" },
      }),
    );
    registry.register(
      createFakeWorker({
        descriptor: { nodeId: "calm", capabilities: ["web_browse"], riskClass: "medium" },
      }),
    );

    const selection = registry.select({ capabilities: ["web_browse"], riskClass: "medium" });
    expect(selection.ok && selection.descriptor.nodeId).toBe("calm");
  });

  it("reports which capabilities nobody provides", () => {
    const registry = new WorkerRegistry();
    registry.register(
      createFakeWorker({ descriptor: { nodeId: "browser", capabilities: ["web_browse"] } }),
    );

    const selection = registry.select({
      capabilities: ["web_browse", "terminal_run"],
      riskClass: "low",
    });

    expect(selection.ok).toBe(false);
    expect(!selection.ok && selection.reason).toBe("missing_capabilities");
    expect(!selection.ok && selection.missing).toEqual(["terminal_run"]);
  });

  it("refuses a worker that is not cleared for the required risk", () => {
    const registry = new WorkerRegistry();
    registry.register(
      createFakeWorker({
        descriptor: { nodeId: "low", capabilities: ["web_browse"], riskClass: "low" },
      }),
    );

    const selection = registry.select({ capabilities: ["web_browse"], riskClass: "high" });
    expect(!selection.ok && selection.reason).toBe("risk_too_low");
  });

  it("says so when nothing is registered", () => {
    const selection = new WorkerRegistry().select({
      capabilities: ["web_browse"],
      riskClass: "low",
    });
    expect(!selection.ok && selection.reason).toBe("no_worker");
  });

  it("orders workers of the same clearance by what they have actually done", () => {
    const registry = new WorkerRegistry();
    for (const nodeId of ["worse", "better"]) {
      registry.register(
        createFakeWorker({
          descriptor: { nodeId, capabilities: ["web_browse"], riskClass: "medium" },
        }),
      );
    }

    // Alphabetical order would pick "better" anyway, so the names are the wrong way round.
    const selection = registry.select(
      { capabilities: ["web_browse"], riskClass: "low" },
      table(scoreOf("worse", 0.9), scoreOf("better", 0.2)),
    );

    expect(selection.ok && selection.descriptor.nodeId).toBe("worse");
  });

  it("does not let a good record buy a clearance the worker does not have", () => {
    const registry = new WorkerRegistry();
    registry.register(
      createFakeWorker({
        descriptor: { nodeId: "risky", capabilities: ["web_browse"], riskClass: "high" },
      }),
    );
    registry.register(
      createFakeWorker({
        descriptor: { nodeId: "calm", capabilities: ["web_browse"], riskClass: "medium" },
      }),
    );

    const selection = registry.select(
      { capabilities: ["web_browse"], riskClass: "medium" },
      table(scoreOf("risky", 1), scoreOf("calm", 0.1)),
    );

    expect(selection.ok && selection.descriptor.nodeId).toBe("calm");
  });

  it("takes a quarantined worker out of rotation even when it is the only capable one", () => {
    const registry = new WorkerRegistry();
    registry.register(
      createFakeWorker({
        descriptor: { nodeId: "burned", capabilities: ["web_browse"], riskClass: "medium" },
      }),
    );

    const selection = registry.select(
      { capabilities: ["web_browse"], riskClass: "low" },
      table(scoreOf("burned", 0.99, true)),
    );

    expect(!selection.ok && selection.reason).toBe("quarantined");
  });

  it("counts a quarantined worker as absent when another one can do the job", () => {
    const registry = new WorkerRegistry();
    for (const nodeId of ["burned", "fresh"]) {
      registry.register(
        createFakeWorker({
          descriptor: { nodeId, capabilities: ["web_browse"], riskClass: "medium" },
        }),
      );
    }

    const selection = registry.select(
      { capabilities: ["web_browse"], riskClass: "low" },
      table(scoreOf("burned", 0.99, true), scoreOf("fresh", 0.1)),
    );

    expect(selection.ok && selection.descriptor.nodeId).toBe("fresh");
  });
});

describe("worker conformance", () => {
  const cases = workerConformance(createFakeWorker());

  for (const entry of cases) {
    it(entry.name, async () => {
      await entry.run();
    });
  }
});
