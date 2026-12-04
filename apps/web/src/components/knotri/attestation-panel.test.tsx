// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { KnotriReputationAttestationSummary } from "@rakazo/contracts";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { KnotriAttestations } from "./attestation-panel";

const calls = vi.hoisted(() => ({
  attestKey: vi.fn(),
  importAttestation: vi.fn(),
  revokeAttestation: vi.fn(),
  renewAttestation: vi.fn(),
}));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@rakazo/ui-web", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@rakazo/ui-web")>();
  return { ...actual, toast: { ...actual.toast, success: toasts.success, error: toasts.error } };
});

vi.mock("../../lib/query/rpc", () => ({
  rpc: {
    knotri: {
      workers: {
        attestKey: calls.attestKey,
        importAttestation: calls.importAttestation,
        revokeAttestation: calls.revokeAttestation,
        renewAttestation: calls.renewAttestation,
      },
    },
  },
}));

const data = vi.hoisted(() => ({ items: [] as KnotriReputationAttestationSummary[] }));

vi.mock("../../lib/query/query", () => ({
  useSpaceQueries: () => ({
    knotri: {
      workers: {
        attestations: {
          queryOptions: () => ({
            queryKey: ["knotri", "attestations"],
            queryFn: async () => ({ items: data.items }),
          }),
        },
      },
    },
  }),
}));

const KEY = ["knotri", "attestations"];

const VOUCH: KnotriReputationAttestationSummary = {
  id: "kra-1",
  digest: "sha256:vouch",
  subject: { issuer: "knotri.partner", keyId: "partner-key" },
  attester: { issuer: "knotri.gateway", keyId: "gateway-key" },
  scope: "自 2026-01 起互换过凭证",
  issuedAt: "2026-01-01T00:00:00.000Z",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  trusted: true,
  expiringSoon: false,
  renewable: false,
  problems: [],
  importedBy: "user-1",
  importedAt: new Date().toISOString(),
  revocation: null,
};

let host: HTMLDivElement;
let queryClient: QueryClient;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls.attestKey.mockReset();
  calls.importAttestation.mockReset();
  calls.revokeAttestation.mockReset();
  calls.renewAttestation.mockReset();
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

const inDialog = (label: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (element) => element.textContent?.trim() === label,
  ) ?? null;

async function show(items: KnotriReputationAttestationSummary[]) {
  data.items = items;
  queryClient.setQueryData(KEY, { items });
  await act(() =>
    root.render(
      <I18nProvider i18n={i18n}>
        <KnotriAttestations />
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

it("says when no key here rests on anybody's word", async () => {
  await show([]);
  expect(document.body.textContent).toContain("No key here rests on somebody else's word.");
});

it("shows each vouch with who vouched, until when, and what it is worth now", async () => {
  await show([
    VOUCH,
    {
      ...VOUCH,
      id: "kra-2",
      digest: "sha256:stale",
      trusted: false,
      problems: ["attestation_expired"],
      expiresAt: "2020-01-01T00:00:00.000Z",
    },
  ]);

  const text = document.body.textContent ?? "";
  expect(text).toContain("partner-key");
  expect(text).toContain("gateway-key");
  expect(text).toContain("自 2026-01 起互换过凭证");
  expect(text).toContain("in force");
  // An expired vouch is not hidden: the document is intact, the relationship is not current.
  expect(text).toContain("expired");
  expect(text).toContain("attestation_expired");
});

it("imports a vouch and says whether it adds a key right now", async () => {
  calls.importAttestation.mockResolvedValue({ added: true, summary: VOUCH });
  await show([]);

  await fill("knotri-attestation-document", JSON.stringify({ version: "knotri.attestation/1" }));
  await act(async () => button("Import")?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  expect(calls.importAttestation).toHaveBeenCalledWith({
    attestation: { version: "knotri.attestation/1" },
  });
  expect(toasts.success).toHaveBeenCalledWith("Vouch accepted: that key's cards can count now");
});

it("does not pretend a vouch that could not be checked added anything", async () => {
  calls.importAttestation.mockResolvedValue({
    added: true,
    summary: { ...VOUCH, trusted: false, problems: ["attestation_key_untrusted"] },
  });
  await show([]);

  await fill("knotri-attestation-document", JSON.stringify({ version: "knotri.attestation/1" }));
  await act(async () => button("Import")?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  expect(toasts.success).toHaveBeenCalledWith(
    "Vouch kept for inspection: it adds no key right now",
  );
});

it("issues a vouch and keeps the document for the other side", async () => {
  calls.attestKey.mockResolvedValue({
    version: "knotri.attestation/1",
    subject: { issuer: "knotri.partner", keyId: "partner-key" },
    attestedBy: { issuer: "knotri.local", keyId: "local-key" },
    scope: "互换过凭证",
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    digest: "sha256:vouch",
    signature: { alg: "Ed25519", value: "sig" },
  });
  await show([]);

  await act(async () => button("Vouch for a key")?.click());
  // Nothing leaves until the key id and the PEM are there.
  expect(inDialog("Vouch")?.disabled).toBe(true);

  await fill("knotri-vouch-issuer", "knotri.partner");
  await fill("knotri-vouch-key", "partner-key");
  await fill("knotri-vouch-pem", "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----");
  await fill("knotri-vouch-scope", "互换过凭证");
  await act(async () => inDialog("Vouch")?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  expect(calls.attestKey).toHaveBeenCalledWith({
    subject: {
      issuer: "knotri.partner",
      keyId: "partner-key",
      publicKeyPem: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----",
    },
    scope: "互换过凭证",
    days: 30,
  });
  // The vouch is a document for the other deployment; the screen hands it over as text.
  const shown = document.body.querySelector<HTMLTextAreaElement>("textarea[readonly]");
  expect(shown?.value).toContain("knotri.attestation/1");
});

it("withdraws a vouch on the record", async () => {
  calls.revokeAttestation.mockResolvedValue({
    ...VOUCH,
    revocation: { at: new Date().toISOString(), by: "user-1", reason: "对端承认钥匙泄露过" },
  });
  await show([VOUCH]);

  await act(async () => button("Withdraw")?.click());
  expect(inDialog("Withdraw")?.disabled).toBe(true);
  await fill("knotri-withdraw-reason", "对端承认钥匙泄露过");
  await act(async () => inDialog("Withdraw")?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  expect(calls.revokeAttestation).toHaveBeenCalledWith({
    digest: "sha256:vouch",
    reason: "对端承认钥匙泄露过",
  });
  expect(toasts.success).toHaveBeenCalledWith("Vouch withdrawn");
});

it("offers no second withdrawal, and shows why the first one happened", async () => {
  await show([
    {
      ...VOUCH,
      revocation: { at: new Date().toISOString(), by: "user-1", reason: "对端承认钥匙泄露过" },
    },
  ]);

  const text = document.body.textContent ?? "";
  expect(text).toContain("revoked");
  expect(text).toContain("user-1");
  expect(text).toContain("对端承认钥匙泄露过");
  expect(button("Withdraw")).toBeNull();
});

it("warns before a vouch lapses, and can carry it forward in one click", async () => {
  calls.renewAttestation.mockResolvedValue({
    added: true,
    summary: { ...VOUCH, digest: "sha256:vouch-2", expiringSoon: false, renewable: true },
  });
  await show([{ ...VOUCH, expiringSoon: true, renewable: true }]);

  expect(document.body.textContent).toContain("lapses soon");

  await act(async () => button("Renew")?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  expect(calls.renewAttestation).toHaveBeenCalledWith({ digest: "sha256:vouch" });
  expect(toasts.success).toHaveBeenCalled();
});

it("offers no renewal for a vouch somebody else signed", async () => {
  // The attester's key is not ours, so the next document has to be signed by them.
  await show([{ ...VOUCH, renewable: false, expiringSoon: true }]);

  expect(document.body.textContent).toContain("lapses soon");
  expect(button("Renew")).toBeNull();
});
