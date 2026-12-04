import type { Db } from "@rakazo/db";
import { mergeCovenants, PersonalCovenantSchema, TaskCovenantSchema } from "@rakazo/knotri";
import { describe, expect, it } from "vitest";
import { actionKindsForTool, actionTargetOf } from "./action-kinds.js";
import { createCovenantGate } from "./covenant-gate.js";

const covenant = mergeCovenants({
  personal: PersonalCovenantSchema.parse({
    id: "pc-gate",
    version: 1,
    forbidden: [{ id: "no-pay", label: "不要付款", actionKinds: ["pay"], targets: ["checkout"] }],
    approval: { autoApprove: true, riskTriggers: ["send"], riskClass: "low" },
    valuePriority: [],
  }),
  task: TaskCovenantSchema.parse({
    id: "cv-task-gate",
    objective: "收集价格",
    successCriteria: [{ kind: "text_present", value: "¥99" }],
  }),
  covenantId: "cv-gate",
});

function fakeDb(rows: {
  dispatch?: { taskId: string } | null;
  covenant?: unknown;
  approval?: { id: string } | null;
}) {
  const calls = { dispatch: 0, covenant: 0, approval: 0 };
  const db = {
    knotriDispatch: {
      findFirst: async () => {
        calls.dispatch += 1;
        return rows.dispatch ?? null;
      },
    },
    knotriTask: {
      findUnique: async () => (rows.dispatch ? { covenantId: "cv-1" } : null),
    },
    knotriCovenant: {
      findUnique: async () => {
        calls.covenant += 1;
        return { body: rows.covenant ?? covenant };
      },
    },
    knotriApproval: {
      findFirst: async () => {
        calls.approval += 1;
        return rows.approval ?? null;
      },
    },
  } as unknown as Db;
  return { db, calls };
}

const input = {
  runId: "run-1",
  spaceId: "space-1",
  userId: "user-1",
  tool: "request_purchase",
  args: { url: "https://shop.example/cart" },
  plan: "allow" as const,
};

describe("covenant gate port", () => {
  it("stays out of the way for a run that has no KNOTRI task", async () => {
    const { db } = fakeDb({ dispatch: null });
    const gate = createCovenantGate(db);
    expect(await gate(input)).toBeNull();
  });

  it("denies an action the frozen covenant forbids", async () => {
    const { db } = fakeDb({ dispatch: { taskId: "task-1" } });
    const gate = createCovenantGate(db);
    expect(await gate(input)).toBe("deny");
  });

  it("denies on a forbidden target even when the tool itself is allowed", async () => {
    const { db } = fakeDb({ dispatch: { taskId: "task-1" } });
    const gate = createCovenantGate(db);
    expect(
      await gate({
        ...input,
        tool: "browser_navigate",
        args: { url: "https://shop.example/checkout" },
      }),
    ).toBe("deny");
  });

  it("lifts a would-be allow to ask when a risk trigger matches", async () => {
    const { db } = fakeDb({ dispatch: { taskId: "task-1" } });
    const gate = createCovenantGate(db);
    expect(await gate({ ...input, tool: "send_email", args: { to: "a@example.com" } })).toBe("ask");
  });

  it("does not downgrade a decision that already asks", async () => {
    const { db } = fakeDb({ dispatch: { taskId: "task-1" } });
    const gate = createCovenantGate(db);
    const verdict = await gate({ ...input, tool: "send_email", plan: "ask" });
    expect(verdict).toBeNull();
  });

  it("lets an approved task through a risk trigger, but never through a red line", async () => {
    const approved = fakeDb({ dispatch: { taskId: "task-1" }, approval: { id: "ap-1" } });
    const gate = createCovenantGate(approved.db);
    expect(await gate({ ...input, tool: "send_email", args: { to: "a@example.com" } })).toBeNull();
    // The same approval cannot unlock a forbidden action.
    expect(await gate(input)).toBe("deny");
  });

  it("caches the run binding so a tool-heavy turn does not re-read the covenant", async () => {
    const { db, calls } = fakeDb({ dispatch: { taskId: "task-1" } });
    const gate = createCovenantGate(db, { ttlMs: 60_000 });
    await gate(input);
    await gate({ ...input, tool: "browser_navigate", args: { url: "https://shop.example" } });
    expect(calls.dispatch).toBe(1);
    expect(calls.covenant).toBe(1);
  });

  it("re-reads the binding once the cache expires", async () => {
    const { db, calls } = fakeDb({ dispatch: { taskId: "task-1" } });
    const gate = createCovenantGate(db, { ttlMs: 0 });
    await gate(input);
    await gate(input);
    expect(calls.dispatch).toBe(2);
  });

  it("ignores a covenant body it cannot parse rather than guessing", async () => {
    const { db } = fakeDb({ dispatch: { taskId: "task-1" }, covenant: { nonsense: true } });
    const gate = createCovenantGate(db);
    expect(await gate(input)).toBeNull();
  });

  it("survives a dispatch row whose task was deleted", async () => {
    const db = {
      knotriDispatch: { findFirst: async () => ({ taskId: "gone" }) },
      knotriTask: { findUnique: async () => null },
      knotriCovenant: { findUnique: async () => null },
      knotriApproval: { findFirst: async () => null },
    } as unknown as Db;
    const gate = createCovenantGate(db);
    expect(await gate(input)).toBeNull();
  });
});

describe("action kinds", () => {
  it("maps a payment tool to every label a covenant might use for it", () => {
    const kinds = actionKindsForTool("request_purchase");
    expect(kinds).toContain("pay");
    expect(kinds).toContain("purchase");
    expect(kinds).toContain("request_purchase");
  });

  it("keeps an unknown tool addressable by its own name", () => {
    expect(actionKindsForTool("some_new_tool")).toEqual(["some_new_tool", "custom"]);
  });

  it("takes the first plausible target from the arguments", () => {
    expect(actionTargetOf({ url: "https://a.example", path: "/x" })).toBe("https://a.example");
    expect(actionTargetOf({ path: "/x" })).toBe("/x");
    expect(actionTargetOf({})).toBeUndefined();
    expect(actionTargetOf(null)).toBeUndefined();
  });
});
