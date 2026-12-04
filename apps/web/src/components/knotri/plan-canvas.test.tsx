// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { KnotriPlanCanvas } from "./plan-canvas";
import type { Plan } from "./plan-draft";

const PLAN: Plan = {
  rootGoal: "收集公开价格",
  rollbackPoint: "s1",
  steps: [
    {
      id: "s1",
      intent: "打开列表页",
      action: "navigate",
      target: "https://shop.example/list",
      requires: [],
      risk: "low",
      optional: false,
    },
    {
      id: "s2",
      intent: "提取价格",
      action: "extract",
      requires: ["s1"],
      risk: "low",
      optional: false,
    },
    {
      id: "s3",
      intent: "导出报价",
      action: "download",
      requires: ["s2"],
      risk: "low",
      optional: false,
    },
  ],
};

let host: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  host = document.createElement("div");
  root = createQueryRoot(host);
});

afterEach(() => act(() => root.unmount()));

/**
 * jsdom has no hit testing, so a test drives the same events a mouse would produce. Each event gets
 * its own `act`: a browser paints between two events, and the handlers read state from that paint.
 */
async function fire(element: EventTarget, type: string, init: MouseEventInit = {}) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
  });
}

const node = (label: string) =>
  [...host.querySelectorAll("button")].find((element) => element.textContent?.includes(label)) ??
  null;

const handle = (step: number) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="Link from step ${step}"]`);

async function show(props: {
  plan?: Plan;
  onChange?: (plan: Plan) => void;
  onSelect?: (id: string | null) => void;
  selectedId?: string | null;
}) {
  const onChange = props.onChange ?? (() => {});
  const onSelect = props.onSelect ?? (() => {});
  await act(() =>
    root.render(
      <I18nProvider i18n={i18n}>
        <KnotriPlanCanvas
          plan={props.plan ?? PLAN}
          selectedId={props.selectedId ?? null}
          onSelect={onSelect}
          {...(props.onChange ? { onChange } : {})}
        />
      </I18nProvider>,
    ),
  );
}

it("draws one box per step and an arrow for every dependency", async () => {
  await show({ onChange: () => {} });

  expect(host.querySelector('[data-testid="plan-canvas"]')).not.toBeNull();
  expect(node("打开列表页")).not.toBeNull();
  expect(node("提取价格")).not.toBeNull();
  expect(node("导出报价")).not.toBeNull();
  // Two dependencies, so two removable arrows.
  expect(host.querySelectorAll('button[aria-label^="Remove dependency"]')).toHaveLength(2);
  expect(host.textContent).toContain("restart here");
});

it("adds a dependency when a handle is dragged onto another step", async () => {
  const onChange = vi.fn();
  const plan: Plan = {
    ...PLAN,
    steps: PLAN.steps.map((step) => ({ ...step, requires: [] })),
    rollbackPoint: "s1",
  };
  await show({ plan, onChange });

  const from = handle(1);
  const to = node("提取价格");
  if (!from || !to) throw new Error("expected a handle and a step");
  await fire(from, "mousedown");
  await fire(to, "mouseup");

  expect(onChange).toHaveBeenCalledTimes(1);
  const next = onChange.mock.calls[0]?.[0] as Plan;
  expect(next.steps.find((step) => step.id === "s2")?.requires).toEqual(["s1"]);
});

it("refuses a dependency that would close a loop", async () => {
  const onChange = vi.fn();
  await show({ onChange });

  const from = handle(2);
  const to = node("打开列表页");
  if (!from || !to) throw new Error("expected a handle and a step");
  await fire(from, "mousedown");
  await fire(to, "mouseup");

  expect(onChange).not.toHaveBeenCalled();
  expect(host.textContent).toContain("That would make the plan circular");
});

it("removes a dependency when its arrow is clicked", async () => {
  const onChange = vi.fn();
  await show({ onChange });

  await act(async () => {
    host
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Remove dependency from step 1 to step 2"]',
      )
      ?.click();
  });

  const next = onChange.mock.calls[0]?.[0] as Plan;
  expect(next.steps.find((step) => step.id === "s2")?.requires).toEqual([]);
});

it("selects a step when it is clicked, but not when it is dragged", async () => {
  const onSelect = vi.fn();
  await show({ onChange: () => {}, onSelect });

  const step = node("提取价格");
  if (!step) throw new Error("expected a step");
  await fire(step, "mousedown", { clientX: 10, clientY: 10 });
  await fire(window, "mousemove", { clientX: 60, clientY: 40 });
  await fire(window, "mouseup");
  await act(async () => step.click());
  expect(onSelect).not.toHaveBeenCalled();

  await fire(step, "mousedown", { clientX: 10, clientY: 10 });
  await fire(window, "mouseup");
  await act(async () => step.click());
  expect(onSelect).toHaveBeenCalledWith("s2");
});

it("moves a step where it was dragged", async () => {
  await show({ onChange: () => {} });

  const step = node("提取价格");
  if (!step) throw new Error("expected a step");
  const before = step.closest("div[style]")?.getAttribute("style");

  await fire(step, "mousedown", { clientX: 10, clientY: 10 });
  await fire(window, "mousemove", { clientX: 70, clientY: 50 });
  await fire(window, "mouseup");

  const after = node("提取价格")?.closest("div[style]")?.getAttribute("style");
  expect(after).not.toBe(before);
});

it("draws no editing affordances for a finished task", async () => {
  await show({ plan: PLAN });

  expect(host.querySelectorAll('button[aria-label^="Link from step"]')).toHaveLength(0);
  expect(host.querySelectorAll('button[aria-label^="Remove dependency"]')).toHaveLength(0);
  expect(host.textContent).not.toContain("Drag a step to move it");
});
