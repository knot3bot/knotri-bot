import type { KnotriTransactionalClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { createAutoReseal, resealFinishedDelegations } from "./auto-reseal.js";
import { KnotriConflictError } from "./errors.js";
import type { createPolicies } from "./policies.js";
import type { createKnotriReceipts } from "./receipts.js";

/**
 * Automatic re-sealing is a write nobody asked for at that moment, so the cases that matter are the
 * ones where it must not write: no policy, no earlier seal, nothing new to fold in.
 */
type TaskRow = { id: string; userId: string | null };
type Seal = { finishedSince: string[]; seals: unknown[] };

function harness(input: {
  tasks?: TaskRow[];
  histories?: Record<string, Seal>;
  autoReseal?: boolean;
  reseal?: (taskId: string) => Promise<void>;
}) {
  const findMany = vi.fn(async () => input.tasks ?? []);
  const history = vi.fn(
    async (_spaceId: string, taskId: string) =>
      input.histories?.[taskId] ?? { finishedSince: [], seals: [] },
  );
  const reseal = vi.fn(async (_actor: unknown, args: { taskId: string }) => {
    if (input.reseal) await input.reseal(args.taskId);
    return {};
  });
  const inForce = vi.fn(async () => ({ autoReseal: input.autoReseal ?? true }));

  const pass = createAutoReseal({
    prisma: { knotriTask: { findMany } } as unknown as KnotriTransactionalClient,
    receipts: { history, reseal } as unknown as ReturnType<typeof createKnotriReceipts>,
    policies: { inForce } as unknown as ReturnType<typeof createPolicies>,
  });
  return { pass, findMany, history, reseal, inForce };
}

describe("automatic re-sealing", () => {
  it("does nothing when the Space policy does not ask for it", async () => {
    const harnessed = harness({ autoReseal: false });
    expect(await harnessed.pass({ spaceId: "space-1" })).toEqual({ considered: 0, resealed: 0 });
    expect(harnessed.findMany).not.toHaveBeenCalled();
    expect(harnessed.reseal).not.toHaveBeenCalled();
  });

  it("seals again when a delegate that was pending now has a receipt", async () => {
    const harnessed = harness({
      tasks: [{ id: "task-1", userId: "user-1" }],
      histories: { "task-1": { seals: [{}], finishedSince: ["child-1"] } },
    });

    expect(await harnessed.pass({ spaceId: "space-1" })).toEqual({ considered: 1, resealed: 1 });
    expect(harnessed.reseal).toHaveBeenCalledWith(
      { userId: "user-1", spaceId: "space-1" },
      { taskId: "task-1", reason: "auto: delegated tasks finished after the seal" },
    );
  });

  it("leaves a task alone when nothing new can be folded in", async () => {
    const harnessed = harness({
      tasks: [
        { id: "unsealed", userId: "user-1" },
        { id: "covered", userId: "user-1" },
      ],
      histories: {
        unsealed: { seals: [], finishedSince: [] },
        covered: { seals: [{}], finishedSince: [] },
      },
    });

    expect(await harnessed.pass({ spaceId: "space-1" })).toEqual({ considered: 2, resealed: 0 });
    expect(harnessed.reseal).not.toHaveBeenCalled();
  });

  it("treats a concurrent seal as the outcome it wanted, and nothing else", async () => {
    const harnessed = harness({
      tasks: [{ id: "task-1", userId: "user-1" }],
      histories: { "task-1": { seals: [{}], finishedSince: ["child-1"] } },
      reseal: async () => {
        throw new KnotriConflictError("already covers everything it can");
      },
    });
    expect(await harnessed.pass({ spaceId: "space-1" })).toEqual({ considered: 1, resealed: 0 });

    const failing = harness({
      tasks: [{ id: "task-2", userId: "user-1" }],
      histories: { "task-2": { seals: [{}], finishedSince: ["child-1"] } },
      reseal: async () => {
        throw new Error("database went away");
      },
    });
    await expect(failing.pass({ spaceId: "space-1" })).rejects.toThrow("database went away");
  });

  it("only visits Spaces whose published policy asks for it", async () => {
    const pack = (autoReseal: boolean) => ({
      id: "policy-1",
      version: 1,
      forbidden: [],
      approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
      valuePriority: [],
      requireEvidence: false,
      autoReseal,
    });
    const rows = [
      { spaceId: "space-on", body: pack(true) },
      { spaceId: "space-off", body: pack(false) },
      { spaceId: "space-broken", body: "not a pack" },
    ];
    const resealFinished = vi.fn(async () => ({ resealed: 1 }));
    const result = await resealFinishedDelegations({
      prisma: {
        knotriCovenant: { findMany: async () => rows },
      } as never,
      service: { resealFinished },
      limit: 3,
    });

    expect(result).toEqual({ spaces: 1, resealed: 1 });
    expect(resealFinished).toHaveBeenCalledWith({ spaceId: "space-on", limit: 3 });
  });
});
