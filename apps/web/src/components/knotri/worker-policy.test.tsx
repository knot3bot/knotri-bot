// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { KnotriWorkerPolicy } from "@rakazo/contracts";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { KnotriWorkers } from "./worker-policy";

const calls = vi.hoisted(() => ({ clearQuarantine: vi.fn(), holdWorker: vi.fn() }));
/** What the panel's own query would return. A refetch has to agree with the seeded cache. */
const data = vi.hoisted(() => ({ items: [] as KnotriWorkerPolicy[] }));

vi.mock("../../lib/query/rpc", () => ({
  rpc: {
    knotri: { workers: { clearQuarantine: calls.clearQuarantine, holdWorker: calls.holdWorker } },
  },
}));

vi.mock("../../lib/query/query", () => ({
  useSpaceQueries: () => ({
    knotri: {
      workers: {
        list: {
          queryOptions: () => ({
            queryKey: ["knotri", "workers"],
            queryFn: async () => ({
              items: data.items,
              windowDays: 7,
              since: "2026-01-01T00:00:00.000Z",
            }),
          }),
        },
      },
    },
  }),
}));

const KEY = ["knotri", "workers"];

let host: HTMLDivElement;
let queryClient: QueryClient;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls.clearQuarantine.mockReset();
  calls.holdWorker.mockReset();
  i18n.load("en", {});
  i18n.activate("en");
  data.items = [];
  queryClient = new QueryClient();
  host = document.createElement("div");
  document.body.append(host);
  root = createQueryRoot(host, queryClient);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function worker(overrides: Partial<KnotriWorkerPolicy> = {}): KnotriWorkerPolicy {
  return {
    nodeId: "worker-1",
    provider: "rakazo",
    capabilities: ["web_browse"],
    riskClass: "medium",
    score: 0.5,
    breakdown: {
      harmonizedRate: 0.5,
      unauthorizedRate: 0.5,
      evidenceCompleteness: 0.5,
      latencyScore: 0.5,
      costScore: 0.5,
    },
    samples: 0,
    quarantined: false,
    quarantineReason: null,
    clearance: null,
    foreign: null,
    hold: null,
    stats: {
      judged: 0,
      harmonized: 0,
      repaired: 0,
      dissonant: 0,
      ended: 0,
      covenantViolations: 0,
      latencyMs: null,
      costMicros: 0,
    },
    ...overrides,
  };
}

function button(label: string) {
  return (
    [...document.body.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === label,
    ) ?? null
  );
}

/** The button inside the open dialog, which is not the one in the row that opened it. */
function inDialog(label: string) {
  return (
    [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (element) => element.textContent?.trim() === label,
    ) ?? null
  );
}

async function click(element: HTMLButtonElement | null) {
  if (!element) throw new Error("no such button");
  await act(async () => {
    element.click();
  });
}

async function type(value: string) {
  const area = document.body.querySelector<HTMLTextAreaElement>("textarea");
  if (!area) throw new Error("no reason field");
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function show(items: KnotriWorkerPolicy[]) {
  data.items = items;
  queryClient.setQueryData(KEY, { items, windowDays: 7, since: "2026-01-01T00:00:00.000Z" });
  await act(() =>
    root.render(
      <I18nProvider i18n={i18n}>
        <KnotriWorkers />
      </I18nProvider>,
    ),
  );
  // The seeded row renders, but the panel's own query settles a macrotask later; asserting before
  // that point passed or failed depending on machine load.
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
}

it("says there is nothing to show when no worker is registered", async () => {
  await show([]);

  expect(document.body.textContent).toContain("No workers are registered yet.");
});

it("shows a measured worker with its score and the samples behind it", async () => {
  await show([
    worker({
      score: 0.83,
      samples: 12,
      stats: {
        judged: 12,
        harmonized: 10,
        repaired: 1,
        dissonant: 1,
        ended: 12,
        covenantViolations: 0,
        latencyMs: 4_000,
        costMicros: 12_000,
      },
    }),
  ]);

  const text = document.body.textContent ?? "";
  expect(text).toContain("worker-1");
  expect(text).toContain("83%");
  expect(text).toContain("12 judged");
  expect(text).not.toContain("no history yet");
});

it("tells an unproven worker apart from a measured one", async () => {
  await show([worker({ nodeId: "fresh", score: 0.5 })]);

  expect(document.body.textContent).toContain("no history yet");
});

it("marks a quarantined worker instead of quietly dropping it", async () => {
  await show([
    worker({ nodeId: "burned", quarantined: true, quarantineReason: "covenant_violations" }),
  ]);

  expect(document.body.textContent).toContain("Quarantined");
  expect(document.body.textContent).toContain("burned");
});

it("keeps the order the server ranked, best first", async () => {
  await show([
    worker({ nodeId: "best", score: 0.9 }),
    worker({ nodeId: "mid", score: 0.6 }),
    worker({ nodeId: "worst", score: 0.2 }),
  ]);

  const text = document.body.textContent ?? "";
  expect(text.indexOf("best")).toBeLessThan(text.indexOf("mid"));
  expect(text.indexOf("mid")).toBeLessThan(text.indexOf("worst"));
});

it("offers a way back only where there is a way out of", async () => {
  await show([
    worker({ nodeId: "burned", quarantined: true, quarantineReason: "covenant_violations" }),
    worker({ nodeId: "steady", score: 0.8 }),
  ]);

  const labels = [...document.body.querySelectorAll("button")].map(
    (element) => element.textContent?.trim() ?? "",
  );
  expect(labels.filter((label) => label === "Release")).toHaveLength(1);
});

it("says who released a worker, when, and on what grounds", async () => {
  await show([
    worker({
      nodeId: "burned",
      clearance: {
        at: new Date().toISOString(),
        by: "user-7",
        reason: "供应商已更换",
        violations: 3,
      },
    }),
  ]);

  const text = document.body.textContent ?? "";
  expect(text).toContain("user-7");
  expect(text).toContain("供应商已更换");
});

it("keeps the release button off until the reason is a sentence", async () => {
  await show([
    worker({ nodeId: "burned", quarantined: true, quarantineReason: "covenant_violations" }),
  ]);

  await click(inDialog("Release") ?? button("Release"));

  const submit = inDialog("Release");
  expect(submit?.disabled).toBe(true);

  await type("ok");
  expect(inDialog("Release")?.disabled).toBe(true);

  await type("供应商已更换并复核");
  await click(inDialog("Release"));

  expect(calls.clearQuarantine).toHaveBeenCalledWith({
    nodeId: "burned",
    reason: "供应商已更换并复核",
  });
});

it("says when part of a score was borrowed from another deployment", async () => {
  await show([
    worker({
      nodeId: "borrowed",
      score: 0.77,
      samples: 3,
      foreign: { score: 0.9, samples: 12, cards: 2 },
      stats: {
        judged: 3,
        harmonized: 2,
        repaired: 1,
        dissonant: 0,
        ended: 3,
        covenantViolations: 0,
        latencyMs: 5_000,
        costMicros: 9_000,
      },
    }),
  ]);

  const text = document.body.textContent ?? "";
  expect(text).toContain("foreign 90% (12 runs)");
  // The local count stays the local count: 3 runs here, 12 borrowed, and the reader can tell.
  expect(text).toContain("3 judged");
});

it("lets a person stop a worker before its record has condemned it", async () => {
  await show([worker({ nodeId: "shifty", score: 0.7 })]);

  await click(button("Stop now"));
  // The submit stays off until the reason is a sentence: the record is the whole point.
  expect(inDialog("Stop it")?.disabled).toBe(true);

  await type("第一次就看它绕过了审批");
  await click(inDialog("Stop it"));

  expect(calls.holdWorker).toHaveBeenCalledWith({
    nodeId: "shifty",
    reason: "第一次就看它绕过了审批",
  });
});

it("shows a worker stopped by hand with the reason, and the one way back", async () => {
  await show([
    worker({
      nodeId: "shifty",
      score: 0.7,
      quarantined: true,
      quarantineReason: "manual_hold",
      hold: { at: new Date().toISOString(), by: "user-9", reason: "越权改了配置" },
    }),
  ]);

  const text = document.body.textContent ?? "";
  expect(text).toContain("Stopped by hand");
  expect(text).toContain("user-9");
  expect(text).toContain("越权改了配置");
  // A hold is not a bad score: the number stays, so the reader is not told it got worse.
  expect(text).toContain("70%");
  expect(button("Release")).not.toBeNull();
  expect(button("Stop now")).toBeNull();
});
