// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { KnotriHandoffImport } from "./handoff-import";

const calls = vi.hoisted(() => ({ acceptHandoff: vi.fn() }));

vi.mock("../../lib/query/rpc", () => ({
  rpc: { knotri: { tasks: { acceptHandoff: calls.acceptHandoff } } },
}));

const ENVELOPE = {
  version: "knotri.envelope/1",
  envelopeId: "envelope-1",
  spaceId: "space-1",
  parentTaskId: "task-parent",
  parentCovenantDigest: "sha256:parent",
  childObjective: "只提取价格",
  covenant: {},
  enforcedForbidden: [],
  subgraph: { rootGoal: "比价", steps: [], rollbackPoint: "s1" },
  inheritedEvidence: [],
  constraints: { forbidden: [], approval: {} },
  issuedAt: "2026-12-03T09:00:00.000Z",
  expiresAt: "2026-12-03T10:00:00.000Z",
  digest: "sha256:envelope",
};

let host: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  calls.acceptHandoff.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createQueryRoot(host, new QueryClient());
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const button = (label: string) =>
  [...document.body.querySelectorAll("button")].find((element) =>
    element.textContent?.includes(label),
  ) ?? null;

async function paste(value: string) {
  const area = document.body.querySelector<HTMLTextAreaElement>("textarea");
  if (!area) throw new Error("no envelope field");
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function show() {
  const onOpenChange = vi.fn();
  const onAccepted = vi.fn();
  await act(() =>
    root.render(
      <I18nProvider i18n={i18n}>
        <KnotriHandoffImport open onOpenChange={onOpenChange} onAccepted={onAccepted} />
      </I18nProvider>,
    ),
  );
  return { onOpenChange, onAccepted };
}

it("cannot be sent before the text is a whole JSON document", async () => {
  await show();

  expect((button("Accept") as HTMLButtonElement | null)?.disabled).toBe(true);
  await paste('{"version": "knotri.envelope/1"');
  expect((button("Accept") as HTMLButtonElement | null)?.disabled).toBe(true);
  expect(document.body.textContent).toContain("not a complete JSON document");
});

it("sends the envelope as a value and opens the task it created", async () => {
  calls.acceptHandoff.mockResolvedValue({
    taskId: "task-child",
    state: "planned",
    parentTaskId: "task-parent",
    envelopeDigest: "sha256:envelope",
    covenantDigest: "sha256:covenant",
    graphDigest: "sha256:graph",
    verifiedAgainstParent: false,
    signatureVerified: false,
    signedBy: null,
    warnings: [],
  });
  const { onOpenChange, onAccepted } = await show();

  await paste(JSON.stringify(ENVELOPE));
  await act(async () => button("Accept")?.click());

  expect(calls.acceptHandoff).toHaveBeenCalledWith({ envelope: ENVELOPE });
  expect(onAccepted).toHaveBeenCalledWith("task-child");
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it("accepts an envelope the receiver could check against the parent's own rows", async () => {
  calls.acceptHandoff.mockResolvedValue({
    taskId: "task-child",
    state: "planned",
    parentTaskId: "task-parent",
    envelopeDigest: "sha256:envelope",
    covenantDigest: "sha256:covenant",
    graphDigest: "sha256:graph",
    verifiedAgainstParent: true,
    signatureVerified: true,
    signedBy: "origin-2026",
    warnings: [],
  });
  const { onAccepted } = await show();

  await paste(JSON.stringify(ENVELOPE));
  await act(async () => button("Accept")?.click());

  expect(onAccepted).toHaveBeenCalledWith("task-child");
});

it("stays open when the server refuses the envelope", async () => {
  calls.acceptHandoff.mockRejectedValue(new Error("envelope_expired"));
  const { onOpenChange, onAccepted } = await show();

  await paste(JSON.stringify(ENVELOPE));
  await act(async () => button("Accept")?.click());

  expect(onAccepted).not.toHaveBeenCalled();
  expect(onOpenChange).not.toHaveBeenCalledWith(false);
});
