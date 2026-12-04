import { createPublicKey, verify } from "node:crypto";
import * as z from "zod";
import { digestOf, IsoDate } from "../primitives.js";

/**
 * A vouch for a key, so trust can travel one step further than the configuration file.
 *
 * A card is only as good as the key that signed it, and a key is only as good as somebody here
 * deciding to trust it. That decision used to have exactly one home — an environment variable — so
 * every new peer meant a deploy. An attestation is the same decision written down and signed: "the
 * holder of key K is issuer I, and I vouch for that". Whoever already configured us can hand us one,
 * and it names the key it is about.
 *
 * Three limits keep the shortcut from becoming a laundering channel:
 * - **One step.** Only a configured key can attest. An attested key cannot attest anybody, so
 *   trust never becomes "a friend of a friend of a friend".
 * - **It expires.** A vouch is about a relationship at a time, not forever.
 * - **It says who vouched.** The card screen shows the attester, because "we checked" and "our
 *   partner says they checked" are different sentences and a reader has to be able to tell them
 *   apart.
 *
 * What it does *not* say: that the subject is good at anything. It says which key belongs to which
 * issuer, which is exactly one fact — the rest still has to come from the counts.
 */

export const ATTESTATION_VERSION = "knotri.attestation/1" as const;

const SIGNATURE_SCHEME = "knotri.attestation.signature/1";

/** The key being vouched for. The PEM travels with the claim: a bare key id proves nothing. */
export const AttestedKeySchema = z.object({
  issuer: z.string().min(1),
  keyId: z.string().min(1),
  publicKeyPem: z.string().min(1),
  algorithm: z.literal("Ed25519"),
});
export type AttestedKey = z.infer<typeof AttestedKeySchema>;

export const ReputationAttestationSchema = z.object({
  version: z.literal(ATTESTATION_VERSION),
  subject: AttestedKeySchema,
  /** The key doing the vouching. Must be one this deployment already trusts. */
  attestedBy: z.object({ issuer: z.string().min(1), keyId: z.string().min(1) }),
  /** What the vouching is about, in the attester's words. Shown, never parsed. */
  scope: z.string().min(1),
  issuedAt: IsoDate,
  expiresAt: IsoDate,
  digest: z.string().min(1),
  signature: z.object({ alg: z.literal("Ed25519"), value: z.string().min(1) }).nullable(),
});
export type ReputationAttestation = z.infer<typeof ReputationAttestationSchema>;

function bodyOf(
  attestation: Omit<ReputationAttestation, "digest" | "signature">,
): Record<string, unknown> {
  return {
    version: attestation.version,
    subject: attestation.subject,
    attestedBy: attestation.attestedBy,
    scope: attestation.scope,
    issuedAt: attestation.issuedAt,
    expiresAt: attestation.expiresAt,
  };
}

/** Content address of the vouch: who, about whom, and until when. */
export function attestationDigest(
  attestation: Omit<ReputationAttestation, "digest" | "signature">,
): string {
  return digestOf(bodyOf(attestation));
}

/** The exact bytes the signature covers. Re-serialising the document does not change them. */
export function attestationSigningPayload(input: {
  digest: string;
  subjectKeyId: string;
  attesterKeyId: string;
}): string {
  return digestOf({
    scheme: SIGNATURE_SCHEME,
    digest: input.digest,
    subject: input.subjectKeyId,
    attestedBy: input.attesterKeyId,
  });
}

export type AttestationSigner = {
  readonly keyId: string;
  readonly issuer: string;
  signPayload(payload: string): string;
};

export type BuildAttestationInput = {
  subject: AttestedKey;
  signer: AttestationSigner;
  scope: string;
  issuedAt: string;
  expiresAt: string;
};

/**
 * Cuts a vouch for somebody else's key.
 *
 * Self-attestation is refused at build time as well as at read time: a document where the subject
 * and the attester are the same key adds a signature and no information, and reading it later as
 * "vouched for" would be the one thing this design exists to prevent.
 */
export function buildAttestation(input: BuildAttestationInput): ReputationAttestation {
  if (input.subject.keyId === input.signer.keyId) {
    throw new Error("An attestation cannot vouch for the key that signs it");
  }
  const unsigned = {
    version: ATTESTATION_VERSION,
    subject: input.subject,
    attestedBy: { issuer: input.signer.issuer, keyId: input.signer.keyId },
    scope: input.scope,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
  };
  const digest = attestationDigest(unsigned);
  const payload = attestationSigningPayload({
    digest,
    subjectKeyId: input.subject.keyId,
    attesterKeyId: input.signer.keyId,
  });
  return {
    ...unsigned,
    digest,
    signature: { alg: "Ed25519", value: input.signer.signPayload(payload) },
  };
}

export type AttestationVerdict = {
  /** True only when a configured key vouched for the subject, intact, and not past its expiry. */
  trusted: boolean;
  problems: string[];
  digest: string;
  subject: AttestedKey | null;
  attester: { issuer: string; keyId: string } | null;
};

/**
 * Checks a vouch the way a receiver should.
 *
 * `roots` is deliberately the set of *configured* keys, not the effective one: passing the effective
 * set would let an attested key attest the next key in the chain, which is the depth this design
 * refuses to have.
 */
export function verifyAttestation(
  attestation: ReputationAttestation,
  roots: readonly { keyId: string; publicKeyPem: string }[],
  now: string,
): AttestationVerdict {
  const problems: string[] = [];
  const actual = attestationDigest(attestation);
  if (actual !== attestation.digest) problems.push("attestation_digest_mismatch");
  if (attestation.subject.keyId === attestation.attestedBy.keyId) {
    problems.push("attestation_self");
  }
  // An expired vouch is not a broken document, it is a relationship that was never renewed.
  if (!(Date.parse(attestation.expiresAt) > Date.parse(now))) problems.push("attestation_expired");

  if (!attestation.signature) {
    problems.push("attestation_unsigned");
    return {
      trusted: false,
      problems,
      digest: actual,
      subject: attestation.subject,
      attester: attestation.attestedBy,
    };
  }

  const root = roots.find((candidate) => candidate.keyId === attestation.attestedBy.keyId);
  if (!root) {
    problems.push("attestation_key_untrusted");
    return {
      trusted: false,
      problems,
      digest: actual,
      subject: attestation.subject,
      attester: attestation.attestedBy,
    };
  }

  const payload = attestationSigningPayload({
    digest: attestation.digest,
    subjectKeyId: attestation.subject.keyId,
    attesterKeyId: attestation.attestedBy.keyId,
  });
  let ok = false;
  try {
    ok = verify(
      null,
      Buffer.from(payload, "utf8"),
      createPublicKey(root.publicKeyPem),
      Buffer.from(attestation.signature.value, "base64url"),
    );
  } catch {
    // A malformed PEM is a deployment problem, and it fails the way the wrong key does.
    ok = false;
  }
  if (!ok) problems.push("attestation_bad_signature");

  return {
    trusted: problems.length === 0,
    problems,
    digest: actual,
    subject: attestation.subject,
    attester: attestation.attestedBy,
  };
}

/** Where a key's place on the list came from. Shown next to the cards it lets in. */
export type KeyOrigin =
  | { kind: "configured" }
  | {
      kind: "attestation";
      attester: { issuer: string; keyId: string };
      digest: string;
      expiresAt: string;
    };

export type EffectiveKey = { keyId: string; publicKeyPem: string; origin: KeyOrigin };

export type AttestedKeys = {
  /** Configured keys first, then every subject an unexpired vouch from one of them names. */
  keys: EffectiveKey[];
  /** Vouches that were read and did not add a key, with the codes that say why. */
  rejected: { digest: string; problems: string[] }[];
};

/**
 * Builds the list of keys a card may be checked against.
 *
 * A configured key always wins over a vouch for the same id: we did that ourselves, and the card
 * screen must not credit a partner for a decision we made. Of two vouches for one key the earliest
 * attester by key id is kept, so the answer does not depend on the order rows came back in.
 */
export function attestedKeys(input: {
  configured: readonly { keyId: string; publicKeyPem: string }[];
  attestations: readonly ReputationAttestation[];
  now: string;
}): AttestedKeys {
  const keys: EffectiveKey[] = input.configured.map((key) => ({
    keyId: key.keyId,
    publicKeyPem: key.publicKeyPem,
    origin: { kind: "configured" },
  }));
  const rejected: { digest: string; problems: string[] }[] = [];
  const seen = new Set(keys.map((key) => key.keyId));

  const ordered = [...input.attestations].sort((left, right) => {
    if (left.attestedBy.keyId !== right.attestedBy.keyId) {
      return left.attestedBy.keyId < right.attestedBy.keyId ? -1 : 1;
    }
    return left.digest < right.digest ? -1 : left.digest > right.digest ? 1 : 0;
  });

  for (const attestation of ordered) {
    const verdict = verifyAttestation(attestation, input.configured, input.now);
    if (!verdict.trusted || !verdict.subject) {
      rejected.push({ digest: verdict.digest, problems: verdict.problems });
      continue;
    }
    if (seen.has(verdict.subject.keyId)) continue;
    seen.add(verdict.subject.keyId);
    keys.push({
      keyId: verdict.subject.keyId,
      publicKeyPem: verdict.subject.publicKeyPem,
      origin: {
        kind: "attestation",
        attester: { issuer: attestation.attestedBy.issuer, keyId: attestation.attestedBy.keyId },
        digest: verdict.digest,
        expiresAt: attestation.expiresAt,
      },
    });
  }

  return { keys, rejected };
}
