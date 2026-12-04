import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import * as z from "zod";
import { digestOf, IsoDate } from "../primitives.js";

/**
 * A receipt outlives the process, the evidence, and often the deployment. It therefore carries its
 * own proof: the body's digest, the audit chain head it was issued over, and a signature a third
 * party can check without asking us anything.
 *
 * The signature covers a small envelope digest rather than the body itself, so verifying a receipt
 * means one hash plus one Ed25519 check — fast enough to run in a browser or on a phone.
 */
export const ReceiptSignatureSchema = z.object({
  alg: z.literal("Ed25519"),
  keyId: z.string().min(1),
  /** base64url over the envelope digest. */
  value: z.string().min(1),
  signedAt: IsoDate,
});
export type ReceiptSignature = z.infer<typeof ReceiptSignatureSchema>;

export const SignedReceiptSchema = z.object({
  /** Exactly what the issuer claimed. Kept opaque here so a receipt format can evolve. */
  body: z.unknown(),
  bodyDigest: z.string().min(1),
  merkleRoot: z.string().min(1),
  issuer: z.string().min(1),
  signature: ReceiptSignatureSchema.nullable(),
});
export type SignedReceipt = z.infer<typeof SignedReceiptSchema>;

const SIGNATURE_SCHEME = "knotri.receipt.signature/1";

/** The exact bytes a signature commits to. Any change to the body changes `bodyDigest` first. */
export function receiptSigningPayload(input: {
  bodyDigest: string;
  merkleRoot: string;
  issuer: string;
  keyId: string;
}): string {
  return digestOf({
    scheme: SIGNATURE_SCHEME,
    bodyDigest: input.bodyDigest,
    merkleRoot: input.merkleRoot,
    issuer: input.issuer,
    keyId: input.keyId,
  });
}

export type ReceiptSigner = {
  readonly keyId: string;
  readonly issuer: string;
  /** PEM. Safe to publish; a receipt names its key so a verifier knows which one to fetch. */
  readonly publicKeyPem: string;
  /**
   * base64url Ed25519 signature over an arbitrary payload. Receipts are not the only document this
   * deployment has to vouch for — a handoff envelope is signed with the same key, and both sides
   * should be able to say "the same key signed this" without a second key pair to keep in sync.
   */
  signPayload(payload: string): string;
  sign(body: unknown, merkleRoot: string, signedAt: string): SignedReceipt;
};

export function generateSigningKeyPair(): { privateKeyPem: string; publicKeyPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

/**
 * Builds a signer from a PKCS#8 PEM. Deployment supplies the key; the kernel never reads env or
 * disk, so the same code signs in tests, in a single-box install, and behind a KMS proxy.
 */
export function createReceiptSigner(input: {
  privateKeyPem: string;
  keyId: string;
  issuer: string;
}): ReceiptSigner {
  const privateKey = createPrivateKey(input.privateKeyPem);
  const publicKeyPem = createPublicKey(privateKey)
    .export({ type: "spki", format: "pem" })
    .toString();
  const signPayload = (payload: string): string =>
    sign(null, Buffer.from(payload, "utf8"), privateKey).toString("base64url");

  return {
    keyId: input.keyId,
    issuer: input.issuer,
    publicKeyPem,
    signPayload,
    sign(body: unknown, merkleRoot: string, signedAt: string): SignedReceipt {
      const bodyDigest = digestOf(body);
      const payload = receiptSigningPayload({
        bodyDigest,
        merkleRoot,
        issuer: input.issuer,
        keyId: input.keyId,
      });
      return {
        body,
        bodyDigest,
        merkleRoot,
        issuer: input.issuer,
        signature: {
          alg: "Ed25519",
          keyId: input.keyId,
          value: signPayload(payload),
          signedAt,
        },
      };
    },
  };
}

/** The key id every throwaway signer uses. Anything keyed off trust can recognise it by name. */
export const EPHEMERAL_KEY_ID = "ephemeral-dev-key";

/** A signer for demos and tests. It says so in its key id, so nobody mistakes it for a real one. */
export function createEphemeralSigner(issuer = "knotri.local"): ReceiptSigner {
  const { privateKeyPem } = generateSigningKeyPair();
  return createReceiptSigner({ privateKeyPem, keyId: EPHEMERAL_KEY_ID, issuer });
}

export type ReceiptVerification = {
  valid: boolean;
  reasons: string[];
  bodyDigest: string;
  /** Null when the receipt carries no signature at all. */
  keyId: string | null;
  signedAt: string | null;
};

/**
 * Offline verification. Given the receipt and a trusted public key, nothing else is needed — no
 * database, no network, no access to the deployment that issued it.
 *
 * An unsigned receipt is reported as `unsigned` rather than invalid: it may still be an honest
 * draft, it just proves nothing.
 */
export function verifySignedReceipt(
  receipt: SignedReceipt,
  options: {
    publicKeyPem: string;
    /** When set, a receipt signed by any other key is refused outright. */
    keyId?: string;
  },
): ReceiptVerification {
  const reasons: string[] = [];
  const parsed = SignedReceiptSchema.parse(receipt);
  const actualDigest = digestOf(parsed.body);

  if (actualDigest !== parsed.bodyDigest) reasons.push("body_digest_mismatch");

  if (!parsed.signature) {
    reasons.push("unsigned");
    return {
      valid: false,
      reasons,
      bodyDigest: actualDigest,
      keyId: null,
      signedAt: null,
    };
  }

  if (options.keyId && parsed.signature.keyId !== options.keyId) {
    reasons.push("unexpected_key_id");
  }

  const payload = receiptSigningPayload({
    bodyDigest: parsed.bodyDigest,
    merkleRoot: parsed.merkleRoot,
    issuer: parsed.issuer,
    keyId: parsed.signature.keyId,
  });

  let signatureOk = false;
  try {
    signatureOk = verify(
      null,
      Buffer.from(payload, "utf8"),
      createPublicKey(options.publicKeyPem),
      Buffer.from(parsed.signature.value, "base64url"),
    );
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) reasons.push("bad_signature");

  return {
    valid: reasons.length === 0,
    reasons,
    bodyDigest: actualDigest,
    keyId: parsed.signature.keyId,
    signedAt: parsed.signature.signedAt,
  };
}

/** Content address of the whole receipt, including its signature. Used for receipt-to-receipt links. */
export function signedReceiptDigest(receipt: SignedReceipt): string {
  return digestOf(receipt);
}
