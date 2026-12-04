import { describe, expect, it } from "vitest";
import { createReceiptSigner, generateSigningKeyPair } from "../receipt/sign.js";
import { SemblanceGraphSchema } from "../semblance/schema.js";
import type { CovenantEnvelope } from "./envelope.js";
import { buildEnvelope, envelopeDigest, verifyEnvelope } from "./envelope.js";
import { signEnvelope, verifyEnvelopeSignature } from "./envelope-signature.js";
import { mergeCovenants } from "./merge.js";
import { personalCovenant, taskCovenant } from "./test-fixtures.test-support.js";

const NOW = "2026-12-03T09:00:00.000Z";
const HOUR = 60 * 60 * 1000;

const graph = SemblanceGraphSchema.parse({
  rootGoal: "收集公开价格",
  steps: [
    { id: "s1", intent: "打开列表页", action: "navigate", target: "https://shop.example/list" },
    { id: "s2", intent: "提取价格", action: "extract", requires: ["s1"] },
  ],
  rollbackPoint: "s1",
});

const covenant = mergeCovenants({
  personal: personalCovenant({
    forbidden: [{ id: "no-pay", label: "不要付款", actionKinds: ["purchase"] }],
    approval: { autoApprove: false, riskTriggers: ["purchase"], riskClass: "low" },
  }),
  task: taskCovenant(),
  covenantId: "cv-parent",
});

function build(): CovenantEnvelope {
  return buildEnvelope({
    envelopeId: "envelope-1",
    spaceId: "space-1",
    parentTaskId: "task-parent",
    parentCovenant: covenant,
    graph,
    stepIds: ["s2"],
    childObjective: "只提取价格",
    ttlMs: HOUR,
    now: NOW,
  });
}

function signerFor(keyId: string, issuer = "origin.example") {
  const { privateKeyPem } = generateSigningKeyPair();
  return createReceiptSigner({ privateKeyPem, keyId, issuer });
}

function trusted(signer: ReturnType<typeof signerFor>) {
  return { keyId: signer.keyId, publicKeyPem: signer.publicKeyPem };
}

function signed(signer = signerFor("origin-2026"), envelope = build()): CovenantEnvelope {
  return signEnvelope(envelope, signer, NOW);
}

describe("covenant envelope signature", () => {
  it("signs without changing which delegation the envelope names", () => {
    const envelope = build();
    const result = signEnvelope(envelope, signerFor("origin-2026"), NOW);

    // The signature sits outside the digest on purpose: signing is not a new delegation, and the
    // digest is what a receiver uses to tell a retry from a second child.
    expect(result.digest).toBe(envelope.digest);
    expect(envelopeDigest(result)).toBe(envelope.digest);
    expect(result.signature?.keyId).toBe("origin-2026");
  });

  it("verifies against a key this deployment trusts", () => {
    const signer = signerFor("origin-2026");
    const verdict = verifyEnvelope(signed(signer), {
      spaceId: "space-1",
      envelopeKeys: [trusted(signer)],
      now: NOW,
    });

    expect(verdict).toEqual({ ok: true, problems: [], warnings: [] });
  });

  it("refuses an envelope signed by a key it was never told to trust", () => {
    const verdict = verifyEnvelope(signed(), {
      spaceId: "space-1",
      envelopeKeys: [trusted(signerFor("someone-else"))],
      now: NOW,
    });

    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toContain("envelope_key_untrusted");
  });

  it("refuses a document edited and re-digested after it was signed", () => {
    const signer = signerFor("origin-2026");
    const envelope = signed(signer);
    // Re-digesting hides the edit from the digest check; only the signature still remembers it.
    const edited = { ...envelope, childObjective: "顺便下个单" };
    const redigested = { ...edited, digest: envelopeDigest(edited) };

    const verdict = verifyEnvelope(redigested, {
      spaceId: "space-1",
      envelopeKeys: [trusted(signer)],
      now: NOW,
    });

    expect(verdict.problems).toContain("envelope_bad_signature");
  });

  it("will not let a signer rename itself under a valid signature", () => {
    const signer = signerFor("origin-2026");
    const envelope = signed(signer);
    if (!envelope.signature) throw new Error("the fixture should be signed");
    const renamed = {
      ...envelope,
      signature: { ...envelope.signature, issuer: "trusted.example" },
    };

    const result = verifyEnvelopeSignature(renamed, [trusted(signer)]);

    expect(result.valid).toBe(false);
    expect(result.problems).toEqual(["envelope_bad_signature"]);
  });

  it("requires a signature once a key is configured", () => {
    const verdict = verifyEnvelope(build(), {
      spaceId: "space-1",
      envelopeKeys: [trusted(signerFor("origin-2026"))],
      now: NOW,
    });

    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toContain("envelope_unsigned");
  });

  it("says a signature could not be checked when it holds no key", () => {
    const verdict = verifyEnvelope(signed(), { spaceId: "space-1", now: NOW });

    // Not a failure: a deployment with no key has no opinion. Calling it verified would be a lie.
    expect(verdict.ok).toBe(true);
    expect(verdict.warnings).toEqual(["envelope_signature_unchecked"]);
  });
});
