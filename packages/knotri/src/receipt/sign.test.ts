import { describe, expect, it } from "vitest";
import { digestOf } from "../primitives.js";
import {
  createEphemeralSigner,
  createReceiptSigner,
  generateSigningKeyPair,
  receiptSigningPayload,
  verifySignedReceipt,
} from "./sign.js";

const body = {
  version: "knotri.receipt/1",
  taskId: "task-1",
  objective: "收集公开价格",
  verdict: { kind: "harmonized", reasons: [] },
  merkleRoot: "sha256:aaa",
};
const merkleRoot = "sha256:chain-head";

function makeSigner() {
  const { privateKeyPem } = generateSigningKeyPair();
  return createReceiptSigner({ privateKeyPem, keyId: "key-2026-01", issuer: "knotri.example" });
}

describe("receipt signing", () => {
  it("signs a body and verifies it with only the public key", () => {
    const signer = makeSigner();
    const receipt = signer.sign(body, merkleRoot, "2026-12-03T00:00:00.000Z");

    const result = verifySignedReceipt(receipt, { publicKeyPem: signer.publicKeyPem });

    expect(result.valid).toBe(true);
    expect(result.reasons).toEqual([]);
    expect(result.keyId).toBe("key-2026-01");
    expect(receipt.bodyDigest).toBe(digestOf(body));
  });

  it("refuses a body changed by one byte after signing", () => {
    const signer = makeSigner();
    const receipt = signer.sign(body, merkleRoot, "2026-12-03T00:00:00.000Z");

    const tampered = { ...receipt, body: { ...body, objective: "收集公开价格 " } };
    const result = verifySignedReceipt(tampered, { publicKeyPem: signer.publicKeyPem });

    expect(result.valid).toBe(false);
    expect(result.reasons).toContain("body_digest_mismatch");
    // The signature itself still matches the digest it committed to. That is the point: changing
    // the body is caught by the digest, changing the digest is caught by the signature.
    expect(result.reasons).not.toContain("bad_signature");
  });

  it("refuses a body and its digest changed together", () => {
    const signer = makeSigner();
    const receipt = signer.sign(body, merkleRoot, "2026-12-03T00:00:00.000Z");
    const forgedBody = { ...body, objective: "转账给陌生人" };

    const result = verifySignedReceipt(
      { ...receipt, body: forgedBody, bodyDigest: digestOf(forgedBody) },
      { publicKeyPem: signer.publicKeyPem },
    );

    expect(result.valid).toBe(false);
    expect(result.reasons).toEqual(["bad_signature"]);
  });

  it("refuses a changed chain head even when the body is untouched", () => {
    const signer = makeSigner();
    const receipt = signer.sign(body, merkleRoot, "2026-12-03T00:00:00.000Z");

    const result = verifySignedReceipt(
      { ...receipt, merkleRoot: "sha256:other" },
      { publicKeyPem: signer.publicKeyPem },
    );

    expect(result.valid).toBe(false);
    expect(result.reasons).toContain("bad_signature");
  });

  it("refuses a receipt signed by another key", () => {
    const receipt = makeSigner().sign(body, merkleRoot, "2026-12-03T00:00:00.000Z");
    const result = verifySignedReceipt(receipt, { publicKeyPem: makeSigner().publicKeyPem });
    expect(result.valid).toBe(false);
    expect(result.reasons).toContain("bad_signature");
  });

  it("flags an unexpected key id when the verifier trusts a specific one", () => {
    const signer = makeSigner();
    const receipt = signer.sign(body, merkleRoot, "2026-12-03T00:00:00.000Z");
    const result = verifySignedReceipt(receipt, {
      publicKeyPem: signer.publicKeyPem,
      keyId: "key-2025-12",
    });
    expect(result.valid).toBe(false);
    expect(result.reasons).toContain("unexpected_key_id");
  });

  it("reports an unsigned draft as unsigned rather than as a broken signature", () => {
    const receipt = {
      body,
      bodyDigest: digestOf(body),
      merkleRoot,
      issuer: "knotri",
      signature: null,
    };
    const result = verifySignedReceipt(receipt, { publicKeyPem: makeSigner().publicKeyPem });
    expect(result.valid).toBe(false);
    expect(result.reasons).toEqual(["unsigned"]);
    expect(result.keyId).toBeNull();
  });

  it("binds the key id, issuer and chain head into the signed payload", () => {
    const payload = receiptSigningPayload({
      bodyDigest: "sha256:b",
      merkleRoot: "sha256:m",
      issuer: "knotri.example",
      keyId: "key-1",
    });
    const other = receiptSigningPayload({
      bodyDigest: "sha256:b",
      merkleRoot: "sha256:m",
      issuer: "knotri.example",
      keyId: "key-2",
    });
    expect(payload).not.toBe(other);
  });

  it("produces the same body digest across keys, so receipts stay comparable", () => {
    const left = makeSigner();
    const right = makeSigner();
    const a = left.sign(body, merkleRoot, "2026-12-03T00:00:00.000Z");
    const b = right.sign(body, merkleRoot, "2026-12-03T00:00:00.000Z");
    expect(a.bodyDigest).toBe(b.bodyDigest);
    expect(a.signature?.value).not.toBe(b.signature?.value);
  });

  it("produces a usable ephemeral signer for demos", () => {
    const signer = createEphemeralSigner();
    const receipt = signer.sign(body, merkleRoot, "2026-12-03T00:00:00.000Z");
    expect(receipt.signature?.keyId).toBe("ephemeral-dev-key");
    expect(verifySignedReceipt(receipt, { publicKeyPem: signer.publicKeyPem }).valid).toBe(true);
  });
});
