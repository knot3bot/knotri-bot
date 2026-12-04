import type { ReceiptSigner } from "@rakazo/knotri";
import { createEphemeralSigner, createReceiptSigner, EPHEMERAL_KEY_ID } from "@rakazo/knotri";
import * as z from "zod";

/**
 * Who this deployment is, and who it is willing to learn from.
 *
 * Two documents leave this process and are read elsewhere — a handoff envelope and, now, a
 * reputation card — and both are only as good as the key behind them. Keeping the key resolution in
 * one module means the env var names, the ephemeral fallback and the "trust nobody by default" rule
 * cannot drift apart between them.
 */

export type TrustedKey = { keyId: string; publicKeyPem: string };

/**
 * The deployment key when configured; otherwise a throwaway key that says so in its id.
 *
 * An ephemeral signer is honest rather than silent: its key id is `ephemeral-dev-key`, it changes on
 * every restart, and nothing that trusts by key id will accept it.
 */
export function resolveSigner(): ReceiptSigner {
  const privateKeyPem = process.env.KNOTRI_RECEIPT_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (!privateKeyPem) return createEphemeralSigner(process.env.KNOTRI_RECEIPT_ISSUER);
  return createReceiptSigner({
    privateKeyPem,
    keyId: process.env.KNOTRI_RECEIPT_KEY_ID ?? "knotri-default",
    issuer: process.env.KNOTRI_RECEIPT_ISSUER ?? "knotri",
  });
}

/**
 * Reads a JSON array of `{ keyId, publicKeyPem }` from an env var. A malformed value is a
 * deployment error and fails loudly: silently trusting nobody would turn every peer document into
 * "unsigned, accepted anyway", which is the one outcome these keys exist to prevent.
 */
export function parseTrustedKeys(raw: string | undefined, envName: string): TrustedKey[] {
  if (!raw?.trim()) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`${envName} must be JSON: a list of { keyId, publicKeyPem }`);
  }
  const parsed = z
    .array(z.object({ keyId: z.string().min(1), publicKeyPem: z.string().min(1) }))
    .safeParse(value);
  if (!parsed.success) {
    throw new Error(`${envName} must be a list of { keyId, publicKeyPem }`);
  }
  // A PEM is stored on one line in an env var; the newlines have to come back for crypto to read it.
  return parsed.data.map((key) => ({
    keyId: key.keyId,
    publicKeyPem: key.publicKeyPem.replace(/\\n/g, "\n"),
  }));
}

/**
 * When nothing is configured a deployment trusts only itself, which is what makes a handoff between
 * its own Spaces verifiable out of the box. An ephemeral key is never trusted, including by its own
 * deployment: it proves nothing and is gone after a restart.
 */
function resolveKeys(
  signer: { keyId: string; publicKeyPem: string },
  raw: string | undefined,
  envName: string,
): TrustedKey[] {
  const configured = parseTrustedKeys(raw, envName);
  if (configured.length > 0) return configured;
  if (signer.keyId === EPHEMERAL_KEY_ID) return [];
  return [{ keyId: signer.keyId, publicKeyPem: signer.publicKeyPem }];
}

/** Keys this deployment accepts handoff envelopes from. */
export function resolveHandoffKeys(
  signer: { keyId: string; publicKeyPem: string },
  raw: string | undefined,
): TrustedKey[] {
  return resolveKeys(signer, raw, "KNOTRI_HANDOFF_TRUSTED_KEYS");
}

/**
 * Where each peer wants its notices. Absent means "nowhere yet": notices are queued and the
 * workbench says they are still owed, which is better than a decision that silently failed to
 * travel. A malformed value is a deployment error and fails loudly, like the trusted-key lists.
 */
export function resolvePeerEndpoints(raw = process.env.KNOTRI_PEER_WEBHOOKS): Map<string, string> {
  if (!raw?.trim()) return new Map();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("KNOTRI_PEER_WEBHOOKS must be JSON: an object mapping issuer to URL");
  }
  const parsed = z.record(z.string().min(1), z.string().url()).safeParse(value);
  if (!parsed.success) {
    throw new Error("KNOTRI_PEER_WEBHOOKS must map each issuer to an http(s) URL");
  }
  return new Map(Object.entries(parsed.data));
}

/**
 * Keys this deployment accepts reputation cards from.
 *
 * Separate from the handoff list on purpose: agreeing to run somebody's delegated plan and agreeing
 * to let their numbers move your ranking are two different decisions, and a deployment may well
 * make one without the other.
 */
export function resolveReputationKeys(
  signer: { keyId: string; publicKeyPem: string },
  raw: string | undefined,
): TrustedKey[] {
  return resolveKeys(signer, raw, "KNOTRI_REPUTATION_TRUSTED_KEYS");
}

/**
 * Everything this deployment signs with and trusts, resolved once at startup.
 *
 * One place reads these env vars, so a configured key always means the same thing to receipts,
 * envelopes and reputation cards, and an unconfigured one always falls back the same way.
 */
export function resolveDeploymentKeys(options: {
  signer?: ReceiptSigner;
  handoffKeys?: readonly TrustedKey[];
  reputationKeys?: readonly TrustedKey[];
}): {
  signer: ReceiptSigner;
  handoffKeys: readonly TrustedKey[];
  reputationKeys: readonly TrustedKey[];
} {
  const signer = options.signer ?? resolveSigner();
  return {
    signer,
    handoffKeys:
      options.handoffKeys ?? resolveHandoffKeys(signer, process.env.KNOTRI_HANDOFF_TRUSTED_KEYS),
    reputationKeys:
      options.reputationKeys ??
      resolveReputationKeys(signer, process.env.KNOTRI_REPUTATION_TRUSTED_KEYS),
  };
}
