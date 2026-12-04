// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { KnotriGraph } from "@rakazo/contracts";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { KnotriPlanCard } from "./plan-card";

const calls = vi.hoisted(() => ({ revisePlan: vi.fn() }));

vi.mock("../../lib/query/rpc", () => ({
  rpc: { knotri: { tasks: { revisePlan: calls.revisePlan } } },
}));

const graph = (body: unknown, revision = 1): KnotriGraph => ({
  id: "graph-1",
  taskId: "task-1",
  revision,
  digest: "digest-1",
  source: "user",
  body,
  createdAt: "2026-01-01T00:00:00.000Z",
});

const PLAN = {
  rootGoal: "收集公开价格",
  rollbackPoint: "s1",
  steps: [
    { id: "s1", intent: "打开列表页", action: "navigate", target: "https://shop.example/list" },
    { id: "s2", intent: "提取价格", action: "extract", requires: ["s1"] },
  ],
};

let host: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  calls.revisePlan.mockReset();
  host = document.createElement("div");
  root = createQueryRoot(host, new QueryClient());
});

afterEach(() => act(() => root.unmount()));

const button = (label: string) =>
  [...host.querySelectorAll("button")].find((element) => element.textContent?.includes(label)) ??
  null;

/** An icon-only control, named for a screen reader rather than for its text. */
const iconButton = (label: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

/** Types the way a person does: React reads `onChange` off the input event, not the value alone. */
function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** The list view is where the fields live; the canvas is the default. */
async function showList(props: { graph: KnotriGraph | null; canEdit: boolean }) {
  await show(props);
  await act(async () => button("List")?.click());
}

async function show(props: { graph: KnotriGraph | null; canEdit: boolean }) {
  await act(() =>
    root.render(
      <I18nProvider i18n={i18n}>
        <KnotriPlanCard taskId="task-1" {...props} />
      </I18nProvider>,
    ),
  );
}

it("shows the plan in order, without an editor when nothing may change", async () => {
  await showList({ graph: graph(PLAN), canEdit: false });

  expect(host.textContent).toContain("打开列表页");
  expect(host.textContent).toContain("https://shop.example/list");
  expect(host.textContent).toContain("after s1");
  expect(button("Edit plan")).toBeNull();
});

it("offers the editor only when the task can still be planned", async () => {
  await show({ graph: graph(PLAN), canEdit: true });
  expect(button("Edit plan")).not.toBeNull();
});

it("marks a plan that has been revised", async () => {
  await show({ graph: graph(PLAN, 3), canEdit: false });
  expect(host.textContent).toContain("v3");
});

it("saves the edited plan against the revision it opened", async () => {
  calls.revisePlan.mockResolvedValue({});
  await showList({ graph: graph(PLAN), canEdit: true });

  await act(async () => button("Edit plan")?.click());
  const purpose = host.querySelector<HTMLInputElement>('input[aria-label="Step 2 purpose"]');
  await act(async () => {
    if (purpose) type(purpose, "提取三款价格");
  });
  await act(async () => button("Save plan")?.click());

  expect(calls.revisePlan).toHaveBeenCalledWith({
    taskId: "task-1",
    expectedRevision: 1,
    graph: {
      rootGoal: "收集公开价格",
      rollbackPoint: "s1",
      steps: [
        {
          id: "s1",
          intent: "打开列表页",
          actionKind: "navigate",
          target: "https://shop.example/list",
          dependsOn: [],
          optional: false,
          risk: "low",
        },
        {
          id: "s2",
          intent: "提取三款价格",
          actionKind: "extract",
          dependsOn: ["s1"],
          optional: false,
          risk: "low",
        },
      ],
    },
  });
});

it("will not save a step that has lost its purpose", async () => {
  await showList({ graph: graph(PLAN), canEdit: true });
  await act(async () => button("Edit plan")?.click());
  const purpose = host.querySelector<HTMLInputElement>('input[aria-label="Step 1 purpose"]');
  await act(async () => {
    if (purpose) type(purpose, "");
  });

  expect(host.textContent).toContain("Every step needs a purpose.");
  const save = button("Save plan") as HTMLButtonElement | null;
  expect(save?.disabled).toBe(true);
});

it("adds and removes steps before saving", async () => {
  await showList({ graph: graph(PLAN), canEdit: true });
  await act(async () => button("Edit plan")?.click());
  await act(async () => iconButton("Remove step 1")?.click());

  expect(host.querySelector('input[aria-label="Step 1 purpose"]')).not.toBeNull();
  expect(host.querySelector('input[aria-label="Step 2 purpose"]')).toBeNull();

  await act(async () => button("Add step")?.click());
  expect(host.querySelector('input[aria-label="Step 2 purpose"]')).not.toBeNull();
});

it("says so when the stored plan cannot be read", async () => {
  await show({ graph: graph({ nonsense: true }), canEdit: true });

  expect(host.textContent).toContain("This task's plan cannot be read");
  expect(button("Edit plan")).toBeNull();
});

it("shows no plan card for a task that has no plan yet", async () => {
  await show({ graph: null, canEdit: true });
  expect(host.textContent).toBe("");
});

it("shows the note a repair left on a step", async () => {
  const noted = {
    ...PLAN,
    steps: [{ ...PLAN.steps[0], note: "价格含税，先确认币种" }, PLAN.steps[1]],
  };
  await showList({ graph: graph(noted, 2), canEdit: false });

  expect(host.textContent).toContain("价格含税，先确认币种");
});
