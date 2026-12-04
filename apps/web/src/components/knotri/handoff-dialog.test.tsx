// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { KnotriHandoffDialog } from "./handoff-dialog";
import type { Plan } from "./plan-draft";

const calls = vi.hoisted(() => ({ handoff: vi.fn() }));

vi.mock("../../lib/query/rpc", () => ({
  rpc: { knotri: { tasks: { handoff: calls.handoff } } },
}));

const PLAN: Plan = {
  rootGoal: "收集公开价格",
  rollbackPoint: "s1",
  steps: [
    {
      id: "s1",
      intent: "打开列表页",
      action: "navigate",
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
  ],
};

let host: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  calls.handoff.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createQueryRoot(host, new QueryClient());
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** The dialog is portalled out of the rendered node, so its controls are found on the document. */
const button = (label: string) =>
  [...document.body.querySelectorAll("button")].find((element) =>
    element.textContent?.includes(label),
  ) ?? null;

/** A base-ui checkbox is a span with a role, not an input, so it is found by its label. */
const byLabel = (label: string) =>
  document.body.querySelector<HTMLElement>(`[aria-label="${label}"]`);

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function show() {
  const onOpenChange = vi.fn();
  await act(() =>
    root.render(
      <I18nProvider i18n={i18n}>
        <KnotriHandoffDialog taskId="task-1" plan={PLAN} open onOpenChange={onOpenChange} />
      </I18nProvider>,
    ),
  );
  return { onOpenChange };
}

it("lists every step, checked by default", async () => {
  await show();

  expect(byLabel("Hand step 1 over")?.getAttribute("aria-checked")).toBe("true");
  expect(byLabel("Hand step 2 over")?.getAttribute("aria-checked")).toBe("true");
  expect(document.body.textContent).toContain("打开列表页");
});

it("cannot be sent with no objective", async () => {
  await show();
  const submit = button("Hand off") as HTMLButtonElement | null;
  expect(submit?.disabled).toBe(true);
});

it("sends the steps that stayed checked", async () => {
  calls.handoff.mockResolvedValue({ childTaskId: "task-2", state: "planned" });
  const { onOpenChange } = await show();

  await act(async () => byLabel("Hand step 1 over")?.click());
  const input = document.body.querySelector<HTMLInputElement>("input");
  await act(async () => {
    if (input) type(input, "只提取价格");
  });
  await act(async () => button("Hand off")?.click());

  expect(calls.handoff).toHaveBeenCalledWith({
    taskId: "task-1",
    objective: "只提取价格",
    stepIds: ["s2"],
    ttlMinutes: 60,
  });
  expect(onOpenChange).toHaveBeenCalledWith(false);
});
