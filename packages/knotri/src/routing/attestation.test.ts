import { describe, expect, it } from "vitest";
import { createReceiptSigner, generateSigningKeyPair } from "../receipt/sign.js";
import type { ReputationAttestation } from "./attestation.js";
import {
  attestationDigest,
  attestedKeys,
  buildAttestation,
  verifyAttestation,
} from "./attestation.js";

const AT = "2026-02-01T00:00:00.000Z";
const LATER = "2026-03-01T00:00:00.000Z";

function signerFor(issuer = "knotri.alpha") {
  const { privateKeyPem } = generateSigningKeyPair();
  return createReceiptSigner({ privateKeyPem, keyId: `key-${issuer}`, issuer });
}

function rootOf(signer: { keyId: string; publicKeyPem: string }) {
  return { keyId: signer.keyId, publicKeyPem: signer.publicKeyPem };
}

/** A vouch from `attester` about `subject`, valid for a month from `AT`. */
function vouch(
  attester: ReturnType<typeof signerFor>,
  subject = signerFor("knotri.beta"),
  overrides: { expiresAt?: string; scope?: string } = {},
): ReputationAttestation {
  return buildAttestation({
    subject: {
      issuer: subject.issuer,
      keyId: subject.keyId,
      publicKeyPem: subject.publicKeyPem,
      algorithm: "Ed25519",
    },
    signer: attester,
    scope: overrides.scope ?? "exchanged cards since 2026-01",
    issuedAt: AT,
    expiresAt: overrides.expiresAt ?? LATER,
  });
}

describe("a vouch for another deployment's key", () => {
  it("names the key it is about, so a receiver can check cards it never configured", () => {
    const alpha = signerFor();
    const beta = signerFor("knotri.beta");
    const document = vouch(alpha, beta);

    const verdict = verifyAttestation(document, [rootOf(alpha)], AT);
    expect(verdict.trusted).toBe(true);
    expect(verdict.problems).toEqual([]);
    expect(verdict.subject?.keyId).toBe(beta.keyId);
    expect(verdict.subject?.publicKeyPem).toBe(beta.publicKeyPem);
    expect(verdict.attester?.keyId).toBe(alpha.keyId);
  });

  it("adds the subject key to the list, and remembers who vouched", () => {
    const alpha = signerFor();
    const beta = signerFor("knotri.beta");
    const keys = attestedKeys({
      configured: [rootOf(alpha)],
      attestations: [vouch(alpha, beta)],
      now: AT,
    });

    expect(keys.keys.map((key) => key.keyId)).toEqual([alpha.keyId, beta.keyId]);
    expect(keys.keys[1]?.origin).toMatchObject({
      kind: "attestation",
      attester: { keyId: alpha.keyId },
    });
  });

  it("refuses a vouch from a key this deployment never configured", () => {
    const stranger = signerFor("knotri.stranger");
    const beta = signerFor("knotri.beta");
    const document = vouch(stranger, beta);

    const verdict = verifyAttestation(document, [], AT);
    expect(verdict.trusted).toBe(false);
    expect(verdict.problems).toContain("attestation_key_untrusted");
  });

  it("does not let an attested key vouch for the next one", () => {
    const alpha = signerFor();
    const beta = signerFor("knotri.beta");
    const gamma = signerFor("knotri.gamma");
    const keys = attestedKeys({
      configured: [rootOf(alpha)],
      // Beta is itself only vouched for; the chain has to stop at one step.
      attestations: [vouch(alpha, beta), vouch(beta, gamma)],
      now: AT,
    });

    expect(keys.keys.map((key) => key.keyId)).toEqual([alpha.keyId, beta.keyId]);
    expect(keys.rejected.map((row) => row.problems)).toContainEqual(["attestation_key_untrusted"]);
  });

  it("stops vouching when the date passes", () => {
    const alpha = signerFor();
    const document = vouch(alpha, signerFor("knotri.beta"), { expiresAt: AT });

    const verdict = verifyAttestation(document, [rootOf(alpha)], LATER);
    expect(verdict.trusted).toBe(false);
    expect(verdict.problems).toContain("attestation_expired");

    const keys = attestedKeys({
      configured: [rootOf(alpha)],
      attestations: [document],
      now: LATER,
    });
    expect(keys.keys).toHaveLength(1);
  });

  it("refuses a document where the subject is the signer", () => {
    const alpha = signerFor();
    expect(() => vouch(alpha, alpha)).toThrow(/cannot vouch for the key that signs it/);

    // And the same thing arriving as a file: it may be intact, and it still means nothing.
    const forged = { ...vouch(alpha, signerFor("knotri.beta")) };
    forged.subject = {
      issuer: alpha.issuer,
      keyId: alpha.keyId,
      publicKeyPem: alpha.publicKeyPem,
      algorithm: "Ed25519",
    };
    const verdict = verifyAttestation(forged, [rootOf(alpha)], AT);
    expect(verdict.problems).toContain("attestation_self");
    expect(verdict.trusted).toBe(false);
  });

  it("rejects edits: a widened scope breaks the digest", () => {
    const alpha = signerFor();
    const document = vouch(alpha, signerFor("knotri.beta"));
    const tampered = { ...document, scope: "vouches for everything" };

    expect(attestationDigest(tampered)).not.toBe(document.digest);
    const verdict = verifyAttestation(tampered, [rootOf(alpha)], AT);
    expect(verdict.problems).toContain("attestation_digest_mismatch");
    expect(verdict.trusted).toBe(false);
  });

  it("keeps a configured key ours, even when a partner vouches for the same id", () => {
    const alpha = signerFor();
    const beta = signerFor("knotri.beta");
    const keys = attestedKeys({
      configured: [rootOf(alpha), rootOf(beta)],
      attestations: [vouch(alpha, beta)],
      now: AT,
    });

    expect(keys.keys).toHaveLength(2);
    // The credit belongs to the decision we made, not to the one somebody offered to make for us.
    expect(keys.keys[1]?.origin).toEqual({ kind: "configured" });
  });

  it("picks one vouch per key, so the answer does not depend on row order", () => {
    const alpha = signerFor();
    const eta = signerFor("knotri.eta");
    const beta = signerFor("knotri.beta");
    const both = [vouch(eta, beta), vouch(alpha, beta)];

    const forward = attestedKeys({
      configured: [rootOf(alpha), rootOf(eta)],
      attestations: both,
      now: AT,
    });
    const backward = attestedKeys({
      configured: [rootOf(alpha), rootOf(eta)],
      attestations: [...both].reverse(),
      now: AT,
    });

    expect(forward.keys.map((key) => key.keyId)).toEqual(backward.keys.map((key) => key.keyId));
    // Alpha sorts first by key id, so alpha is the one on the record.
    expect(forward.keys[2]?.origin).toMatchObject({
      kind: "attestation",
      attester: { keyId: alpha.keyId },
    });
  });

  it("says why a vouch added nothing instead of dropping it silently", () => {
    const alpha = signerFor();
    const keys = attestedKeys({
      configured: [rootOf(alpha)],
      attestations: [vouch(alpha, signerFor("knotri.beta"), { expiresAt: AT })],
      now: LATER,
    });

    expect(keys.rejected).toEqual([
      { digest: expect.stringMatching(/^sha256:/), problems: ["attestation_expired"] },
    ]);
  });
});
