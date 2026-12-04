import { installAuditEventStore } from "@rakazo/db";
import type { AuditEntry } from "@rakazo/knotri";
import { TaskEventSchema } from "@rakazo/knotri";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MIRRORED_EVENTS, mirrorTaskAudit, noteKnotriAudit } from "./audit-journal.js";

/**
 * The mirror, against a fake audit store: what each hop of a task's chain is called in the
 * organization's log, who it is attributed to, and what it says. The rows' identity is checked
 * here too, because that is the whole reason a second pass writes nothing.
 */

function fakeStore() {
  const rows: Array<Record<string, unknown>> = [];
  return {
    rows,
    auditEvent: {
      createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
        rows.push(...data);
        return { count: data.length };
      }),
    },
    space: {
      findUnique: vi.fn(async () => ({ organizationId: "org-1", name: "Acme" })),
    },
    user: {
      findUnique: vi.fn(async () => ({ email: "owner@example.test" })),
    },
    member: { findMany: vi.fn(async () => []) },
  };
}

const actor = { userId: "user-1", spaceId: "space-1" };

function entry(overrides: Partial<AuditEntry> & Pick<AuditEntry, "seq" | "event">): AuditEntry {
  return {
    at: "2026-01-01T00:00:00.000Z",
    from: "planned",
    to: "dispatched",
    digest: `sha256:${"0".repeat(64)}`,
    prevDigest: null,
    ...overrides,
  } as AuditEntry;
}

let store: ReturnType<typeof fakeStore>;

beforeEach(() => {
  store = fakeStore();
  installAuditEventStore(store as never);
});

afterEach(() => installAuditEventStore(undefined));

describe("MIRRORED_EVENTS", () => {
  it("names every transition the kernel can record, and says which ones it drops", () => {
    // A `Record<TaskEvent, …>` cannot miss one; this pins the drops, which are a judgement call
    // and not a gap: the executor starting and reporting back sit between two recorded decisions.
    const dropped = TaskEventSchema.options.filter((event) => MIRRORED_EVENTS[event] === null);
    expect(dropped).toEqual(["start", "finish"]);
    expect(MIRRORED_EVENTS.dispatch?.action).toBe("knotri.task.dispatched");
    expect(MIRRORED_EVENTS.harmonize?.action).toBe("knotri.task.harmonized");
    expect(MIRRORED_EVENTS.cancel?.action).toBe("knotri.task.cancelled");
  });

  it("treats a verdict as the deployment's own and an approval as a person's", () => {
    expect(MIRRORED_EVENTS.harmonize?.by).toBe("system");
    expect(MIRRORED_EVENTS.dissonate?.by).toBe("system");
    expect(MIRRORED_EVENTS.dispatch?.by).toBe("person");
    expect(MIRRORED_EVENTS.cancel?.by).toBe("person");
  });
});

describe("mirrorTaskAudit", () => {
  it("writes one row per hop, named after the task and the position in its chain", async () => {
    await mirrorTaskAudit(actor, "task-1", [
      entry({ seq: 2, event: "dispatch", from: "planned", to: "dispatched" }),
    ]);

    expect(store.rows).toEqual([
      expect.objectContaining({
        id: "knotri:task-1:2",
        organizationId: "org-1",
        spaceId: "space-1",
        action: "knotri.task.dispatched",
        actorType: "user",
        actorId: "user-1",
        targetType: "knotri_task",
        targetId: "task-1",
        outcome: "success",
        metadata: expect.objectContaining({
          from: "planned",
          to: "dispatched",
          event: "dispatch",
          knotri_seq: 2,
        }),
      }),
    ]);
  });

  it("records a verdict as the deployment's, and a failed one as a failure", async () => {
    await mirrorTaskAudit(actor, "task-1", [
      entry({ seq: 5, event: "dissonate", from: "verifying", to: "dissonant" }),
    ]);

    expect(store.rows).toEqual([
      expect.objectContaining({
        action: "knotri.task.dissonant",
        actorType: "system",
        actorId: null,
        outcome: "failure",
      }),
    ]);
  });

  it("skips the hops that only move a task between two recorded decisions", async () => {
    await mirrorTaskAudit(actor, "task-1", [
      entry({ seq: 3, event: "start", from: "dispatched", to: "executing" }),
      entry({ seq: 4, event: "finish", from: "executing", to: "verifying" }),
    ]);

    expect(store.rows).toEqual([]);
  });

  it("gives the same hop the same row id every time, so a replayed chain is not a second row", async () => {
    const hops = [
      entry({ seq: 1, event: "plan", from: "drafted", to: "planned" }),
      entry({ seq: 2, event: "dispatch" }),
    ];
    await mirrorTaskAudit(actor, "task-1", hops);
    const first = store.rows.map((row) => row.id);
    await mirrorTaskAudit(actor, "task-1", hops);

    expect(store.rows).toHaveLength(4);
    expect(store.rows.map((row) => row.id)).toEqual([...first, ...first]);
  });
});

describe("noteKnotriAudit", () => {
  it("records an action with no hop of its own, under the id the caller chose", async () => {
    await noteKnotriAudit(actor, {
      id: "knotri:clearance:kwc-1",
      action: "knotri.worker.quarantine_cleared",
      target: { type: "knotri_worker", id: "stub-worker" },
      metadata: { violations: 3 },
    });

    expect(store.rows).toEqual([
      expect.objectContaining({
        id: "knotri:clearance:kwc-1",
        action: "knotri.worker.quarantine_cleared",
        actorType: "user",
        actorId: "user-1",
        targetType: "knotri_worker",
        targetId: "stub-worker",
        outcome: "success",
        metadata: { violations: 3 },
      }),
    ]);
  });
});
