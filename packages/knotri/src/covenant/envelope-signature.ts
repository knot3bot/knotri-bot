import { createPublicKey, verify } from "node:crypto";
import * as z from "zod";
import { digestOf, IsoDate } from "../primitives.js";

/**
 * An envelope leaves one deployment and is read by another. The digest proves the document was not
 * edited in transit; the signature is what proves it was cut by a deployment the receiver has
 * decided to trust. Without it, a handoff is only as honest as the channel it arrived through.
 *
 * The signature commits to the envelope digest rather than the body, so it stays valid when the
 * same document is re-serialised, and a verifier needs one hash plus one Ed25519 check.
 */
export const EnvelopeSignatureSchema = z.object({
  alg: z.literal("Ed25519"),
  /** Which key signed. The receiver looks this up in its own list of trusted keys. */
  keyId: z.string().min(1),
  /** Who cut the envelope. Free text; the key id is what actually identifies the signer. */
  issuer: z.string().min(1),
  /** base64url over `envelopeSigningPayload`. */
  value: z.string().min(1),
  signedAt: IsoDate,
});
export type EnvelopeSignature = z.infer<typeof EnvelopeSignatureSchema>;

const SIGNATURE_SCHEME = "knotri.envelope.signature/1";

/** The exact bytes a signature commits to. `issuer` is inside it, so renaming the signer fails. */
export function envelopeSigningPayload(input: {
  digest: string;
  issuer: string;
  keyId: string;
}): string {
  return digestOf({
    scheme: SIGNATURE_SCHEME,
    digest: input.digest,
    issuer: input.issuer,
    keyId: input.keyId,
  });
}

/** What signing needs, and all it needs. `ReceiptSigner` satisfies this structurally. */
export type EnvelopeSigner = {
  readonly keyId: string;
  readonly issuer: string;
  signPayload(payload: string): string;
};

/** A public key the receiver accepts envelopes from. */
export type TrustedEnvelopeKey = { keyId: string; publicKeyPem: string };

/**
 * Returns a copy carrying a signature. The digest is untouched: it names the delegation, and a
 * re-signed envelope is still the same delegation rather than a new one.
 */
export function signEnvelope<T extends { digest: string; signature?: EnvelopeSignature | null }>(
  envelope: T,
  signer: EnvelopeSigner,
  signedAt: string,
): Omit<T, "signature"> & { signature: EnvelopeSignature } {
  const payload = envelopeSigningPayload({
    digest: envelope.digest,
    issuer: signer.issuer,
    keyId: signer.keyId,
  });
  return {
    ...envelope,
    signature: {
      alg: "Ed25519",
      keyId: signer.keyId,
      issuer: signer.issuer,
      value: signer.signPayload(payload),
      signedAt,
    },
  };
}

export type EnvelopeSignatureVerdict = {
  /** True only when a trusted key checked out. An unsigned envelope is not "fine but unproven". */
  valid: boolean;
  problems: string[];
  keyId: string | null;
  issuer: string | null;
};

/**
 * Checks the signature against the keys this deployment trusts. A signature from a key that is not
 * on the list is refused as `untrusted`, not as `bad`: the document may be perfectly intact and
 * still come from somebody the receiver never agreed to work with.
 */
export function verifyEnvelopeSignature(
  envelope: { digest: string; signature?: EnvelopeSignature | null },
  trusted: readonly TrustedEnvelopeKey[],
): EnvelopeSignatureVerdict {
  const signature = envelope.signature;
  if (!signature) {
    return { valid: false, problems: ["envelope_unsigned"], keyId: null, issuer: null };
  }
  const key = trusted.find((candidate) => candidate.keyId === signature.keyId);
  if (!key) {
    return {
      valid: false,
      problems: ["envelope_key_untrusted"],
      keyId: signature.keyId,
      issuer: signature.issuer,
    };
  }

  const payload = envelopeSigningPayload({
    digest: envelope.digest,
    issuer: signature.issuer,
    keyId: signature.keyId,
  });
  let ok = false;
  try {
    ok = verify(
      null,
      Buffer.from(payload, "utf8"),
      createPublicKey(key.publicKeyPem),
      Buffer.from(signature.value, "base64url"),
    );
  } catch {
    // A malformed PEM is a configuration problem, and it fails the same way a wrong key does.
    ok = false;
  }
  return {
    valid: ok,
    problems: ok ? [] : ["envelope_bad_signature"],
    keyId: signature.keyId,
    issuer: signature.issuer,
  };
}
