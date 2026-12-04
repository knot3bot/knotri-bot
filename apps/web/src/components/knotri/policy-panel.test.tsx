// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { KnotriPolicyPack } from "@rakazo/contracts";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { KnotriPolicy } from "./policy-panel";

const calls = vi.hoisted(() => ({ publish: vi.fn(), impact: vi.fn() }));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@rakazo/ui-web", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@rakazo/ui-web")>();
  return { ...actual, toast: { ...actual.toast, success: toasts.success, error: toasts.error } };
});

vi.mock("../../lib/query/rpc", () => ({
  rpc: { knotri: { policies: { publish: calls.publish, impact: calls.impact } } },
}));

const data = vi.hoisted(() => ({
  pack: null as KnotriPolicyPack | null,
  organization: null as KnotriPolicyPack | null,
  items: [] as KnotriPolicyPack[],
}));

vi.mock("../../lib/query/query", () => ({
  useSpaceQueries: () => ({
    knotri: {
      policies: {
        get: {
          queryOptions: () => ({
            queryKey: ["knotri", "policy"],
            queryFn: async () => ({
              pack: data.pack,
              organization: data.organization,
              effective: data.pack ?? data.organization,
              canPublish: true,
            }),
          }),
        },
        history: {
          queryOptions: () => ({
            queryKey: ["knotri", "policy-history"],
            queryFn: async () => ({
              space: { current: data.items[0]?.id ?? null, items: data.items },
              organization: { current: null, items: [] },
            }),
          }),
        },
      },
    },
  }),
}));

const KEY = ["knotri", "policy"];
const HISTORY_KEY = ["knotri", "policy-history"];

const PACK: KnotriPolicyPack = {
  id: "cv-policy-3",
  version: 3,
  digest: `sha256:${"a".repeat(64)}`,
  forbidden: [{ id: "no-refund", label: "不要退款", actionKinds: ["refund"], targets: [] }],
  approval: { autoApprove: false, riskTriggers: [], riskClass: "medium" },
  valuePriority: [],
  requireEvidence: true,
  autoReseal: false,
  sources: [{ scope: "space", version: 3, digest: `sha256:${"a".repeat(64)}` }],
  note: "上线前收紧",
  publishedBy: "user-1",
  publishedAt: "2026-12-01T00:00:00.000Z",
};

let host: HTMLDivElement;
let queryClient: QueryClient;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls.publish.mockReset();
  calls.impact.mockReset();
  toasts.success.mockReset();
  toasts.error.mockReset();
  data.pack = null;
  data.organization = null;
  data.items = [];
  i18n.load("en", {});
  i18n.activate("en");
  queryClient = new QueryClient();
  host = document.createElement("div");
  document.body.append(host);
  root = createQueryRoot(host, queryClient);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const button = (label: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (element) => element.textContent?.trim() === label,
  ) ?? null;

async function show(pack: KnotriPolicyPack | null, history: KnotriPolicyPack[] = []) {
  data.pack = pack;
  data.items = history.length > 0 ? history : pack ? [pack] : [];
  queryClient.setQueryData(KEY, {
    pack,
    organization: data.organization,
    effective: pack ?? data.organization,
    canPublish: true,
  });
  queryClient.setQueryData(HISTORY_KEY, {
    space: { current: data.items[0]?.id ?? null, items: data.items },
    organization: { current: null, items: [] },
  });
  await act(() =>
    root.render(
      <I18nProvider i18n={i18n}>
        <KnotriPolicy />
      </I18nProvider>,
    ),
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
}

async function fill(id: string, value: string) {
  const field = document.body.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`);
  if (!field) throw new Error(`no field ${id}`);
  const setter = Object.getOwnPropertyDescriptor(
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype,
    "value",
  )?.set;
  await act(async () => {
    setter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("shows the pack in force without asking anybody to read a digest", async () => {
  await show(PACK);

  expect(host.textContent).toContain("Version 3");
  expect(host.textContent).toContain("不要退款");
  expect(host.textContent).toContain("refund");
  expect(host.textContent).toContain("A person approves before a step runs");
  expect(host.textContent).toContain("Risk ceiling medium");
  expect(host.textContent).toContain("A checkable criterion is required");
  expect(host.textContent).toContain("上线前收紧");
});

it("says plainly when a Space has no floor yet", async () => {
  await show(null);

  expect(host.textContent).toContain("No policy yet");
  expect(host.textContent).not.toContain("in force");
});

it("seeds the next version from the one in force and sends what changed", async () => {
  calls.publish.mockResolvedValue({ ...PACK, id: "cv-policy-4", version: 4 });
  await show(PACK);

  await act(async () => button("Publish a version")?.click());
  await fill("knotri-policy-note", "把退款也划进红线");
  await act(async () => button("Publish")?.click());

  expect(calls.publish).toHaveBeenCalledTimes(1);
  expect(calls.publish.mock.calls[0]?.[0]).toMatchObject({
    scope: "space",
    autoReseal: false,
    forbidden: [{ id: "no-refund", label: "不要退款", actionKinds: ["refund"] }],
    approval: { autoApprove: false, riskClass: "medium" },
    requireEvidence: true,
    note: "把退款也划进红线",
  });
  expect(toasts.success).toHaveBeenCalled();
});

it("will not publish a version that does not say why", async () => {
  await show(PACK);

  await act(async () => button("Publish a version")?.click());
  expect(button("Publish")?.disabled).toBe(true);

  await fill("knotri-policy-note", "紧");
  expect(button("Publish")?.disabled).toBe(true);

  await fill("knotri-policy-note", "收紧退款");
  expect(button("Publish")?.disabled).toBe(false);
});

it("lets a version require evidence the kernel can check", async () => {
  calls.publish.mockResolvedValue(PACK);
  await show({ ...PACK, requireEvidence: false });

  await act(async () => button("Publish a version")?.click());
  await act(async () => button("Must be checkable")?.click());
  await fill("knotri-policy-note", "不接受人工判断");
  await act(async () => button("Publish")?.click());

  expect(calls.publish.mock.calls[0]?.[0]).toMatchObject({ requireEvidence: true });
});

it("lists the versions it replaced, so lowering the floor stays visible", async () => {
  const older: KnotriPolicyPack = {
    ...PACK,
    id: "cv-policy-1",
    version: 1,
    digest: `sha256:${"b".repeat(64)}`,
    note: "第一版",
  };
  await show(PACK, [PACK, older]);

  expect(host.textContent).toContain("Earlier versions");
  expect(host.textContent).toContain("Version 1");
  expect(host.textContent).toContain("第一版");
});

it("does not report a publication that failed", async () => {
  calls.publish.mockRejectedValue(new Error("policy is at version 4"));
  await show(PACK);

  await act(async () => button("Publish a version")?.click());
  await fill("knotri-policy-note", "再紧一点");
  await act(async () => button("Publish")?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  expect(toasts.error).toHaveBeenCalled();
  expect(toasts.success).not.toHaveBeenCalled();
});

it("shows a floor inherited from the organization and says so", async () => {
  data.organization = {
    ...PACK,
    id: "org-policy-2",
    sources: [{ scope: "organization", version: 2, digest: PACK.digest }],
  };
  await show(null);

  expect(host.textContent).toContain("Inherited from the organization");
  expect(host.textContent).toContain("organization included");
  expect(host.textContent).toContain("不要退款");
});

it("previews what a draft would stop before publishing it", async () => {
  calls.impact.mockResolvedValue({
    digest: `sha256:${"c".repeat(64)}`,
    tasks: [
      {
        taskId: "task-1",
        objective: "对比价格",
        state: "executing",
        problems: [],
        rules: ["policy-forbidden-1"],
        steps: ["s2"],
      },
    ],
    counts: { running: 3, affected: 1, steps: 1 },
  });
  await show(PACK);

  await act(async () => button("Publish a version")?.click());
  await act(async () => button("Check impact")?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  expect(calls.impact).toHaveBeenCalledTimes(1);
  expect(calls.impact.mock.calls[0]?.[0]).toMatchObject({ draft: { scope: "space" } });
  expect(document.body.textContent).toContain("1 of 3 running tasks would be stopped at 1 steps");
  // Previewing is not publishing.
  expect(calls.publish).not.toHaveBeenCalled();
});

it("publishes an organization floor when that is what was asked for", async () => {
  calls.publish.mockResolvedValue(PACK);
  await show(PACK);

  await act(async () => button("Publish a version")?.click());
  await act(async () => button("Every Space in the organization")?.click());
  await fill("knotri-policy-note", "组织统一收紧");
  await act(async () => button("Publish")?.click());

  expect(calls.publish.mock.calls[0]?.[0]).toMatchObject({ scope: "organization" });
});
