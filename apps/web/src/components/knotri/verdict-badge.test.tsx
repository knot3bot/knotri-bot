// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { KnotriTaskState, KnotriTaskSummary } from "@rakazo/contracts";
import { QueryClient } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot as createQueryRootWithProvider } from "../../lib/query/query-root.test-support";
import { KnotriStateBadge, KnotriVerdictBadge } from "./verdict-badge";

// `<Trans>` is compiled into the runtime component by the Lingui macro, so a provider is what
// makes it render (an empty catalog falls back to the source string). Only the link and the one
// call the badge makes are stood in for.
vi.mock("react-router-dom", () => ({
  Link: ({ to, children, ...rest }: ComponentProps<"a"> & { to: string }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

const knotri = vi.hoisted(() => ({ byRun: vi.fn() }));
vi.mock("../../lib/query/rpc", () => {
  const rpc = { knotri: { tasks: knotri } };
  return {
    rpc,
    rpcForSpace: () => rpc,
    createSpaceRpc: () => rpc,
    selectedSpaceId: () => null,
    SPACE_SELECTED_EVENT: "space-selected",
  };
});

const RUN = "run-1";

let host: HTMLDivElement;
let queryClient: QueryClient;
let root: ReturnType<typeof createQueryRootWithProvider>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  knotri.byRun.mockReset();
  queryClient = new QueryClient();
  host = document.createElement("div");
  root = createQueryRootWithProvider(host, queryClient);
});
afterEach(() => act(() => root.unmount()));

const task = (state: KnotriTaskState, objective = "Read the pricing page"): KnotriTaskSummary => ({
  id: "task-1",
  spaceId: "space-1",
  botId: null,
  threadId: null,
  state,
  objective,
  covenantId: "covenant-1",
  covenantVersion: 1,
  covenantDigest: "digest-1",
  parentTaskId: null,
  deadlineAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const badge = () => host.querySelector('[data-slot="badge"]');
const label = () => badge()?.textContent ?? null;
const variant = () => badge()?.getAttribute("data-variant") ?? null;

/** Renders with the run's answer already in the cache, as a second visit to a chat has it. */
const showTask = async (task: KnotriTaskSummary | null) => {
  queryClient.setQueryData(["knotri", "by-run", RUN], { task });
  await act(() =>
    root.render(
      <I18nProvider i18n={i18n}>
        <KnotriVerdictBadge runId={RUN} />
      </I18nProvider>,
    ),
  );
};

/** Renders one node alone, for the chip that has no query of its own. */
const renderAlone = async (node: ReactNode) => {
  const cell = document.createElement("div");
  const cellRoot = createRoot(cell);
  await act(() => cellRoot.render(<I18nProvider i18n={i18n}>{node}</I18nProvider>));
  const text = cell.textContent;
  await act(() => cellRoot.unmount());
  return text;
};

it("says nothing under a reply that has no KNOTRI task", async () => {
  await act(() =>
    root.render(
      <I18nProvider i18n={i18n}>
        <KnotriVerdictBadge runId={null} />
      </I18nProvider>,
    ),
  );
  expect(host.innerHTML).toBe("");
  // The query must not mount either: a transcript holds thousands of ordinary messages.
  expect(knotri.byRun).not.toHaveBeenCalled();
});

it("asks the server which task a run belongs to", async () => {
  knotri.byRun.mockResolvedValue({ task: null });
  await act(() =>
    root.render(
      <I18nProvider i18n={i18n}>
        <KnotriVerdictBadge runId={RUN} />
      </I18nProvider>,
    ),
  );
  expect(knotri.byRun).toHaveBeenCalledWith({ runId: RUN });
});

it("links a verified reply to its task and names what was verified", async () => {
  await showTask(task("harmonized"));
  expect(label()).toBe("Verified");
  expect(host.querySelector("a")?.getAttribute("href")).toBe("/app/knotri?task=task-1");
  expect(host.textContent).toContain("Read the pricing page");
});

it("distinguishes a repair from a clean verification", async () => {
  await showTask(task("repaired"));
  expect(label()).toBe("Verified after a repair");
  expect(variant()).toBe("secondary");
});

it("treats a failed run and a dissonant one alike: neither verified", async () => {
  for (const state of ["dissonant", "failed"] as const) {
    await showTask(task(state));
    expect(label()).toBe("Failed verification");
    expect(variant()).toBe("destructive");
  }
});

it("shows a task still in flight as in progress rather than as a result", async () => {
  await showTask(task("executing"));
  expect(label()).toBe("Verifying…");
});

it("renders nothing when the run has no task of its own", async () => {
  await showTask(null);
  expect(host.innerHTML).toBe("");
});

it("keeps the state chip readable for every state the kernel can reach", async () => {
  const states: KnotriTaskState[] = [
    "drafted",
    "planned",
    "awaiting_human",
    "dispatched",
    "executing",
    "verifying",
    "harmonized",
    "repaired",
    "dissonant",
    "blocked",
    "failed",
    "cancelled",
  ];
  const labels: (string | null)[] = [];
  for (const state of states) labels.push(await renderAlone(<KnotriStateBadge state={state} />));
  expect(labels).toEqual([
    "Draft",
    "Planned",
    "Waiting for you",
    "Dispatched",
    "Running",
    "Verifying",
    "Verified",
    "Repaired",
    "Dissonant",
    "Blocked",
    "Failed",
    "Cancelled",
  ]);
});
