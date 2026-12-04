// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { KnotriGraph } from "@rakazo/contracts";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { KnotriPlanHistory } from "./plan-history";

const TASK = "task-1";
const history = vi.hoisted(() => ({ current: [] as KnotriGraph[] }));

vi.mock("../../lib/query/query", () => ({
  useSpaceQueries: () => ({
    knotri: {
      tasks: {
        graphHistory: {
          queryOptions: ({ input }: { input: { taskId: string } }) => ({
            queryKey: ["knotri", "graph-history", input.taskId],
            queryFn: async () => ({ taskId: input.taskId, items: history.current }),
          }),
        },
      },
    },
  }),
}));

vi.mock("../../lib/locale/relative-time", () => ({ formatRelativeTime: () => "just now" }));

const PLAN = {
  rootGoal: "收集公开价格",
  rollbackPoint: "s1",
  steps: [
    { id: "s1", intent: "打开列表页", action: "navigate" },
    { id: "s2", intent: "提取价格", action: "extract", requires: ["s1"] },
  ],
};

const REPAIRED = {
  ...PLAN,
  steps: [
    ...PLAN.steps,
    { id: "s3", intent: "核对价格是否含税", action: "extract", requires: ["s1"] },
  ],
};

function graph(revision: number, source: KnotriGraph["source"], body: unknown): KnotriGraph {
  return {
    id: `graph-${revision}`,
    taskId: TASK,
    revision,
    digest: `digest-${revision}`,
    source,
    body,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

let host: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  history.current = [];
  host = document.createElement("div");
  queryClient = new QueryClient();
  root = createQueryRoot(host, queryClient);
});

afterEach(() => act(() => root.unmount()));

async function show(items: KnotriGraph[]) {
  history.current = items;
  queryClient.setQueryData(["knotri", "graph-history", TASK], { taskId: TASK, items });
  await act(() =>
    root.render(
      <I18nProvider i18n={i18n}>
        <KnotriPlanHistory taskId={TASK} />
      </I18nProvider>,
    ),
  );
}

const button = (label: string) =>
  [...host.querySelectorAll("button")].find((element) => element.textContent?.trim() === label) ??
  null;

it("stays out of the way until the plan has actually changed", async () => {
  await show([]);
  expect(host.textContent).toBe("");

  await show([graph(1, "planner", PLAN)]);
  expect(host.textContent).toBe("");
});

it("lists each revision with who wrote it", async () => {
  await show([graph(1, "planner", PLAN), graph(2, "repair", REPAIRED)]);

  expect(host.textContent).toContain("Plan history");
  expect(host.textContent).toContain("v1");
  expect(host.textContent).toContain("Planner");
  expect(host.textContent).toContain("v2");
  expect(host.textContent).toContain("Repair");
});

it("shows what a repair added only when asked", async () => {
  await show([graph(1, "planner", PLAN), graph(2, "repair", REPAIRED)]);

  // The first revision has nothing to compare against, so it offers no diff at all.
  expect(button("See changes")).not.toBeNull();
  expect(host.textContent).not.toContain("核对价格是否含税");

  await act(async () => button("See changes")?.click());

  expect(host.textContent).toContain("核对价格是否含税");
  expect(host.textContent).toContain("+");
  expect(host.textContent).toContain("s3");
  expect(button("Hide changes")).not.toBeNull();

  await act(async () => button("Hide changes")?.click());
  expect(host.textContent).not.toContain("核对价格是否含税");
});

it("says a step's reason changed rather than guessing at the new text", async () => {
  const reworded = {
    ...PLAN,
    steps: [{ ...PLAN.steps[0], intent: "打开列表页并等待加载" }, PLAN.steps[1]],
  };
  await show([graph(1, "planner", PLAN), graph(2, "user", reworded)]);

  await act(async () => button("See changes")?.click());

  expect(host.textContent).toContain("~");
  expect(host.textContent).toContain("purpose");
});

it("admits when a stored revision cannot be read", async () => {
  await show([graph(1, "planner", PLAN), graph(2, "repair", { steps: "not a plan" })]);

  await act(async () => button("See changes")?.click());

  expect(host.textContent).toContain("cannot be read");
});
