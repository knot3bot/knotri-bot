import type { KnotriVerdict } from "@rakazo/contracts";
import type { EffectiveCovenant } from "@rakazo/knotri";
import { mergeCovenants } from "@rakazo/knotri";
import { describe, expect, it } from "vitest";
import { receiptDocument } from "./receipt-document.js";

/**
 * The receipt has to answer "which rules was this task allowed to run under" months later, when the
 * Space may have moved on and the pack may have a dozen newer versions. It names the floor by digest
 * rather than quoting it: the merged red lines are already in the document, and the digest is what
 * a reader matches against the version history.
 */

const covenant = mergeCovenants({
  personal: {
    id: "pc-1",
    version: 1,
    forbidden: [{ id: "no-pay", label: "不要付款", actionKinds: ["pay"], targets: [] }],
    approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
    valuePriority: [],
  },
  task: {
    objective: "对比价格",
    successCriteria: [{ kind: "text_present", value: "¥999" }],
    forbidden: [],
  },
  covenantId: "cv-task-1",
});

const check = { severity: "none", reasons: [], checks: [] } as unknown as KnotriVerdict["object"];

const verdict: KnotriVerdict = {
  id: "verdict-1",
  taskId: "task-1",
  dispatchId: "dispatch-1",
  traceId: "trace-1",
  verdict: "harmonized",
  object: check,
  semblance: check,
  covenant: check,
  confidence: null,
  repairs: [],
  dissonance: null,
  judgeModel: null,
  costMicros: 0,
  decidedAt: "2026-12-04T00:00:00.000Z",
  receiptId: null,
};

function document(covenantOverride: EffectiveCovenant) {
  return receiptDocument({
    spaceId: "space-1",
    taskId: "task-1",
    covenant: covenantOverride,
    verdict,
    auditHead: "sha256:head",
    children: [],
    pending: [],
    merkleRoot: "sha256:root",
    issuedAt: "2026-12-04T00:00:00.000Z",
    seal: 1,
    supersedes: null,
  });
}

describe("receiptDocument and the Space floor", () => {
  it("names the policy digest the task was frozen under", () => {
    const body = document({ ...covenant, policyDigest: "sha256:policy" });
    expect(body.policy).toEqual({ digest: "sha256:policy" });
  });

  it("says null rather than nothing when the Space had no pack", () => {
    // "No floor" and "a floor we cannot name" are different claims, and only one of them is true.
    expect(document({ ...covenant, policyDigest: null }).policy).toBeNull();
  });

  it("still quotes the merged red lines, so the document stands without the pack", () => {
    const body = document({ ...covenant, policyDigest: "sha256:policy" });
    expect(body.forbidden).toEqual(["no-pay"]);
  });

  it("writes the seal and the document it replaces", () => {
    const body = receiptDocument({
      spaceId: "space-1",
      taskId: "task-1",
      covenant,
      verdict,
      auditHead: "sha256:head",
      children: [],
      pending: [],
      merkleRoot: "sha256:root",
      issuedAt: "2026-12-04T00:00:00.000Z",
      seal: 2,
      supersedes: { receiptId: "receipt-1", digest: "sha256:first" },
    });
    expect(body.seal).toBe(2);
    expect(body.supersedes).toEqual({ receiptId: "receipt-1", digest: "sha256:first" });
  });
});
