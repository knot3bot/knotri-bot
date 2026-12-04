// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { KnotriReputationCardSummary } from "@rakazo/contracts";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { KnotriReputation } from "./reputation-panel";

const calls = vi.hoisted(() => ({
  exportReputation: vi.fn(),
  importReputation: vi.fn(),
  revokeReputation: vi.fn(),
}));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

// The toast is the only place the untrusted outcome is said out loud, so it is stood in for.
vi.mock("@rakazo/ui-web", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@rakazo/ui-web")>();
  return { ...actual, toast: { ...actual.toast, success: toasts.success, error: toasts.error } };
});

vi.mock("../../lib/query/rpc", () => ({
  rpc: {
    knotri: {
      workers: {
        exportReputation: calls.exportReputation,
        importReputation: calls.importReputation,
        revokeReputation: calls.revokeReputation,
      },
    },
  },
}));

const data = vi.hoisted(() => ({ items: [] as KnotriReputationCardSummary[] }));

vi.mock("../../lib/query/query", () => ({
  useSpaceQueries: () => ({
    knotri: {
      workers: {
        reputationCards: {
          queryOptions: () => ({
            queryKey: ["knotri", "reputation"],
            queryFn: async () => ({ items: data.items }),
          }),
        },
      },
    },
  }),
}));

const KEY = ["knotri", "reputation"];

const CARD: KnotriReputationCardSummary = {
  id: "krc-1",
  issuer: "knotri.partner",
  keyId: "partner-key",
  digest: "sha256:card",
  trusted: true,
  workers: 3,
  window: { from: "2026-01-01T00:00:00.000Z", to: "2026-01-08T00:00:00.000Z" },
  generatedAt: "2026-01-08T00:00:00.000Z",
  importedBy: "user-1",
  importedAt: new Date().toISOString(),
  problems: [],
  revocation: null,
  attestedBy: null,
};

let host: HTMLDivElement;
let queryClient: QueryClient;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls.exportReputation.mockReset();
  calls.importReputation.mockReset();
  calls.revokeReputation.mockReset();
  toasts.success.mockReset();
  toasts.error.mockReset();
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

/** The dialog reuses the row's label, so the submit has to be found inside it. */
const inDialog = (label: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (element) => element.textContent?.trim() === label,
  ) ?? null;

async function show(items: KnotriReputationCardSummary[]) {
  data.items = items;
  queryClient.setQueryData(KEY, { items });
  await act(() =>
    root.render(
      <I18nProvider i18n={i18n}>
        <KnotriReputation />
      </I18nProvider>,
    ),
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
}

async function type(value: string) {
  const area = document.body.querySelector<HTMLTextAreaElement>("#knotri-reputation-card");
  if (!area) throw new Error("no card field");
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("says when no card has been imported", async () => {
  await show([]);

  expect(document.body.textContent).toContain("No cards have been imported into this Space.");
});

it("shows each card with who signed it and whether that counted", async () => {
  await show([
    CARD,
    {
      ...CARD,
      id: "krc-2",
      issuer: "knotri.stranger",
      trusted: false,
      problems: ["reputation_key_untrusted"],
    },
  ]);

  const text = document.body.textContent ?? "";
  expect(text).toContain("knotri.partner");
  expect(text).toContain("partner-key");
  expect(text).toContain("trusted");
  expect(text).toContain("untrusted");
  // The code is shown, not swallowed: it is what tells an operator which key to add.
  expect(text).toContain("reputation_key_untrusted");
});

it("cuts a card and shows it with the workers it had to leave out", async () => {
  calls.exportReputation.mockResolvedValue({
    card: { version: "knotri.reputation/1", digest: "sha256:cut", workers: [] },
    omitted: 2,
    since: "2026-01-01T00:00:00.000Z",
  });
  await show([]);

  await act(async () => button("Cut a card")?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  const area = document.body.querySelector<HTMLTextAreaElement>("textarea[readonly]");
  expect(area?.value).toContain("sha256:cut");
  expect(document.body.textContent).toContain("workers were left out");
});

it("keeps import off until the pasted text parses, then sends the document", async () => {
  calls.importReputation.mockResolvedValue({
    added: true,
    summary: { ...CARD, id: "krc-9", digest: "sha256:pasted" },
  });
  await show([]);

  expect(button("Import")?.disabled).toBe(true);

  await type("{not json");
  expect(button("Import")?.disabled).toBe(true);

  await type(JSON.stringify({ version: "knotri.reputation/1", digest: "sha256:pasted" }));
  expect(button("Import")?.disabled).toBe(false);

  await act(async () => button("Import")?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  expect(calls.importReputation).toHaveBeenCalledWith({
    card: { version: "knotri.reputation/1", digest: "sha256:pasted" },
  });
});

it("tells an untrusted import apart from a verified one", async () => {
  calls.importReputation.mockResolvedValue({
    added: true,
    summary: { ...CARD, id: "krc-9", trusted: false, problems: ["reputation_key_untrusted"] },
  });
  await show([]);

  await type(JSON.stringify({ version: "knotri.reputation/1", digest: "sha256:pasted" }));
  await act(async () => button("Import")?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  // The honest message: it is kept so a person can add the key, and it does not count yet.
  expect(toasts.success).toHaveBeenCalledWith(
    "Card kept for inspection: no trusted key here can check it",
  );
});

it("withdraws a card on the record, and says the refusal sticks", async () => {
  calls.revokeReputation.mockResolvedValue({
    ...CARD,
    revocation: { at: new Date().toISOString(), by: "user-1", reason: "对端已承认是测试数据" },
  });
  await show([CARD]);

  await act(async () => button("Revoke")?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  const area = document.body.querySelector<HTMLTextAreaElement>("#knotri-revoke-reason");
  if (!area) throw new Error("no reason field");
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;

  // Nothing leaves until the reason is a sentence.
  expect(inDialog("Revoke")?.disabled).toBe(true);
  await act(async () => {
    setter?.call(area, "对端已承认是测试数据");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(inDialog("Revoke")?.disabled).toBe(false);
  await act(async () => inDialog("Revoke")?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  expect(calls.revokeReputation).toHaveBeenCalledWith({
    digest: "sha256:card",
    reason: "对端已承认是测试数据",
  });
  expect(toasts.success).toHaveBeenCalledWith("Card revoked");
});

it("shows a revoked card as refused, with the reason, and offers no second refusal", async () => {
  await show([
    {
      ...CARD,
      revocation: { at: new Date().toISOString(), by: "user-1", reason: "对端已承认是测试数据" },
    },
  ]);

  const text = document.body.textContent ?? "";
  expect(text).toContain("revoked");
  expect(text).toContain("user-1");
  expect(text).toContain("对端已承认是测试数据");
  expect(button("Revoke")).toBeNull();
});

it("importing a card this Space refused does not pretend it counted", async () => {
  calls.importReputation.mockResolvedValue({
    added: false,
    summary: {
      ...CARD,
      revocation: { at: new Date().toISOString(), by: "user-1", reason: "测试数据" },
    },
  });
  await show([]);

  await type(JSON.stringify({ version: "knotri.reputation/1", digest: "sha256:card" }));
  await act(async () => button("Import")?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  expect(toasts.success).toHaveBeenCalledWith(
    "This card was revoked here, and importing it again does not undo that",
  );
});

it("says who vouched for a key this deployment never configured", async () => {
  await show([
    {
      ...CARD,
      attestedBy: {
        issuer: "knotri.gateway",
        keyId: "gateway-key",
        digest: "sha256:vouch",
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      },
    },
  ]);

  // "trusted" alone would credit us for a decision a partner made; the row has to name them.
  const text = document.body.textContent ?? "";
  expect(text).toContain("Counts because");
  expect(text).toContain("gateway-key");
});
