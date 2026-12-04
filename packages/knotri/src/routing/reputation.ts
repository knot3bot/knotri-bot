import { createPublicKey, verify } from "node:crypto";
import * as z from "zod";
import { digestOf, Id, IsoDate } from "../primitives.js";
import type { WorkerOutcomeStats, WorkerScore } from "./worker-score.js";
import { scoreWorker } from "./worker-score.js";

/**
 * A track record that stops at the deployment border is only half a track record: a worker with a
 * hundred good runs next door still looks unproven here. Reputation cards are how that knowledge
 * travels — a signed, anonymised summary one deployment hands to another.
 *
 * The card is counted, not rated. It says how many runs were judged, how many came out harmonious,
 * how often a red line was crossed, how long and how much. It never says what the work was about,
 * who asked for it, or which task it belonged to: a card that named tasks would be a leak wearing
 * a metric's clothes.
 */

export const REPUTATION_VERSION = "knotri.reputation/1" as const;

/**
 * A card row. `latencyMs` is the median, not a total, so a reader cannot divide by it to learn how
 * many runs there were; `judged` already says that, on purpose.
 */
export const ReputationWorkerSchema = z.object({
  nodeId: Id,
  judged: z.number().int().nonnegative(),
  harmonized: z.number().int().nonnegative(),
  repaired: z.number().int().nonnegative(),
  dissonant: z.number().int().nonnegative(),
  /** Dispatches that ended at all, whatever the ending. Judged/ended is evidence completeness. */
  ended: z.number().int().nonnegative(),
  covenantViolations: z.number().int().nonnegative(),
  latencyMs: z.number().int().nonnegative().nullable(),
  costMicros: z.number().int().nonnegative(),
});
export type ReputationWorker = z.infer<typeof ReputationWorkerSchema>;

export const ReputationSignatureSchema = z.object({
  alg: z.literal("Ed25519"),
  /** base64url over `reputationSigningPayload`. The key id lives on the card, not here. */
  value: z.string().min(1),
});

export const ReputationCardSchema = z.object({
  version: z.literal(REPUTATION_VERSION),
  issuer: z.string().min(1),
  keyId: z.string().min(1),
  /**
   * The floor the issuer applied. Every listed worker has at least this many judged runs, and a
   * verifier re-checks it: "we anonymised" is a claim unless the reader can test it.
   */
  minSamples: z.number().int().positive(),
  window: z.object({ from: IsoDate, to: IsoDate }),
  generatedAt: IsoDate,
  workers: z.array(ReputationWorkerSchema),
  digest: z.string().min(1),
  signature: ReputationSignatureSchema.nullable(),
});
export type ReputationCard = z.infer<typeof ReputationCardSchema>;

/**
 * Five judged runs is the smallest record that describes a pattern rather than an incident. Below
 * it, a row is a single task pointing at itself, and publishing it would be a de-anonymisation.
 */
export const MIN_REPUTATION_SAMPLES = 5;

/**
 * How much a foreign record may weigh against the local one. Four samples' worth: enough that a
 * worker nobody here has run yet starts from something measured, too little to outvote a local
 * record someone here actually watched.
 */
export const REPUTATION_PRIOR_CAP = 4;

const SIGNATURE_SCHEME = "knotri.reputation.signature/1";

/** The exact fields the digest covers. Unknown keys on an incoming card never enter it. */
function bodyOf(card: Omit<ReputationCard, "digest" | "signature">): Record<string, unknown> {
  return {
    version: card.version,
    issuer: card.issuer,
    keyId: card.keyId,
    minSamples: card.minSamples,
    window: card.window,
    generatedAt: card.generatedAt,
    workers: card.workers,
  };
}

/** Content address of the claim: counts, window, and who is making it. */
export function reputationDigest(card: Omit<ReputationCard, "digest" | "signature">): string {
  return digestOf(bodyOf(card));
}

/** The exact bytes the signature commits to. Re-serialising the card does not change them. */
export function reputationSigningPayload(input: {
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

export type ReputationSigner = {
  readonly keyId: string;
  readonly issuer: string;
  signPayload(payload: string): string;
};

export type BuildReputationInput = {
  issuer: string;
  keyId: string;
  window: { from: string; to: string };
  generatedAt: string;
  minSamples?: number;
  stats: readonly WorkerOutcomeStats[];
};

/**
 * Turns a Space's counted outcomes into a card.
 *
 * Workers below the floor are dropped and counted, not rounded up: a card that quietly included a
 * one-run worker would be a card whose published floor is a lie.
 */
export function buildReputationCard(input: BuildReputationInput): {
  card: ReputationCard;
  omitted: number;
} {
  const minSamples = input.minSamples ?? MIN_REPUTATION_SAMPLES;
  const measured = input.stats.filter((row) => row.judged >= minSamples);
  const workers: ReputationWorker[] = measured
    .map((row) => ({
      nodeId: row.nodeId,
      judged: row.judged,
      harmonized: row.harmonized,
      repaired: row.repaired,
      dissonant: row.dissonant,
      ended: row.ended,
      covenantViolations: row.covenantViolations,
      latencyMs: row.latencyMs,
      costMicros: row.costMicros,
    }))
    .sort((left, right) => (left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0));

  const unsigned = {
    version: REPUTATION_VERSION,
    issuer: input.issuer,
    keyId: input.keyId,
    minSamples,
    window: { from: input.window.from, to: input.window.to },
    generatedAt: input.generatedAt,
    workers,
  };
  return {
    card: { ...unsigned, digest: reputationDigest(unsigned), signature: null },
    omitted: input.stats.length - measured.length,
  };
}

/** Returns a copy carrying a signature. The digest is untouched: it names the claim. */
export function signReputationCard(card: ReputationCard, signer: ReputationSigner): ReputationCard {
  const payload = reputationSigningPayload({
    digest: card.digest,
    issuer: card.issuer,
    keyId: card.keyId,
  });
  return {
    ...card,
    signature: { alg: "Ed25519", value: signer.signPayload(payload) },
  };
}

export type TrustedReputationKey = { keyId: string; publicKeyPem: string };

export type ReputationVerdict = {
  /** True only when a trusted key checked out and the counts are self-consistent. */
  valid: boolean;
  problems: string[];
  digest: string;
  keyId: string | null;
  issuer: string | null;
  /** True when the card was signed by a key on this deployment's list. */
  trusted: boolean;
};

/**
 * Checks a card the way a receiver should: recompute the digest, re-check the floor, then the
 * signature against the keys this deployment trusts.
 *
 * A card from an untrusted key is reported as `reputation_key_untrusted`, not as a bad signature:
 * it may be perfectly intact and still come from somebody we never agreed to learn from.
 */
export function verifyReputationCard(
  card: ReputationCard,
  trusted: readonly TrustedReputationKey[],
): ReputationVerdict {
  const problems: string[] = [];
  const actual = reputationDigest(card);
  if (actual !== card.digest) problems.push("reputation_digest_mismatch");

  for (const worker of card.workers) {
    const counted = worker.harmonized + worker.repaired + worker.dissonant;
    if (counted !== worker.judged) {
      problems.push(`reputation_counts_inconsistent:${worker.nodeId}`);
    }
    if (worker.judged < card.minSamples) {
      problems.push(`reputation_below_floor:${worker.nodeId}`);
    }
    if (worker.harmonized + worker.repaired + worker.dissonant > worker.ended) {
      problems.push(`reputation_ended_inconsistent:${worker.nodeId}`);
    }
  }

  if (!card.signature) {
    problems.push("reputation_unsigned");
    return {
      valid: false,
      problems,
      digest: actual,
      keyId: null,
      issuer: card.issuer,
      trusted: false,
    };
  }

  const key = trusted.find((candidate) => candidate.keyId === card.keyId);
  if (!key) {
    problems.push("reputation_key_untrusted");
    return {
      valid: false,
      problems,
      digest: actual,
      keyId: card.keyId,
      issuer: card.issuer,
      trusted: false,
    };
  }

  const payload = reputationSigningPayload({
    digest: card.digest,
    issuer: card.issuer,
    keyId: card.keyId,
  });
  let ok = false;
  try {
    ok = verify(
      null,
      Buffer.from(payload, "utf8"),
      createPublicKey(key.publicKeyPem),
      Buffer.from(card.signature.value, "base64url"),
    );
  } catch {
    // A malformed PEM is a configuration problem, and it fails the way a wrong key does.
    ok = false;
  }
  if (!ok) problems.push("reputation_bad_signature");

  return {
    valid: problems.length === 0,
    problems,
    digest: actual,
    keyId: card.keyId,
    issuer: card.issuer,
    trusted: true,
  };
}

/**
 * Puts one Space's foreign cards into the shape the router sorts by, one entry per worker.
 *
 * Cards are summed, not averaged: each card counts its own runs, and a worker seen by three
 * deployments has three times the record. The same card imported twice must not count twice — the
 * caller dedupes by digest before calling, and this function trusts that it did.
 */
export function foreignTable(
  cards: readonly { workers: readonly ReputationWorker[] }[],
): Record<string, WorkerOutcomeStats> {
  const sums = new Map<
    string,
    WorkerOutcomeStats & { latencyWeight: number; latencySum: number }
  >();
  for (const card of cards) {
    for (const worker of card.workers) {
      const row = sums.get(worker.nodeId) ?? {
        nodeId: worker.nodeId,
        judged: 0,
        harmonized: 0,
        repaired: 0,
        dissonant: 0,
        ended: 0,
        covenantViolations: 0,
        consecutiveCovenantViolations: 0,
        latencyMs: null,
        costMicros: 0,
        latencyWeight: 0,
        latencySum: 0,
      };
      row.judged += worker.judged;
      row.harmonized += worker.harmonized;
      row.repaired += worker.repaired;
      row.dissonant += worker.dissonant;
      row.ended += worker.ended;
      row.covenantViolations += worker.covenantViolations;
      row.costMicros += worker.costMicros;
      if (worker.latencyMs !== null) {
        row.latencyWeight += worker.judged;
        row.latencySum += worker.latencyMs * worker.judged;
      }
      sums.set(worker.nodeId, row);
    }
  }

  const table: Record<string, WorkerOutcomeStats> = {};
  for (const [nodeId, row] of sums) {
    table[nodeId] = {
      nodeId,
      judged: row.judged,
      harmonized: row.harmonized,
      repaired: row.repaired,
      dissonant: row.dissonant,
      ended: row.ended,
      covenantViolations: row.covenantViolations,
      // A quarantine is this deployment's decision. Another deployment's streak never closes a
      // door here: a card that could quarantine would hand every peer a switch over our workers.
      consecutiveCovenantViolations: 0,
      latencyMs: row.latencyWeight > 0 ? Math.round(row.latencySum / row.latencyWeight) : null,
      costMicros: row.costMicros,
    };
  }
  return table;
}

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

/**
 * Shrinks the local score toward the foreign one.
 *
 * `weight = min(foreign samples, REPUTATION_PRIOR_CAP)`, so four foreign runs can nudge a local
 * record and cannot outvote it. With no local runs at all the foreign score simply becomes the
 * score — the alternative is calling a worker with a hundred runs next door "unproven".
 *
 * Quarantine is copied from the local score untouched: a foreign record can lower a ranking, and
 * only a local record can take a worker out of the rotation.
 */
export function blendWithReputation(
  local: WorkerScore,
  foreign: WorkerScore | null,
  cards = 0,
): WorkerScore {
  if (!foreign || foreign.samples <= 0) return { ...local, foreign: null };

  const priorWeight = Math.min(foreign.samples, REPUTATION_PRIOR_CAP);
  const total = local.samples + priorWeight;
  const score =
    total === 0 ? local.score : (local.samples * local.score + priorWeight * foreign.score) / total;

  return {
    ...local,
    score: round4(Math.min(1, Math.max(0, score))),
    // With no local runs, the borrowed breakdown is the only one that matches the borrowed score.
    breakdown: local.samples === 0 ? foreign.breakdown : local.breakdown,
    foreign: { score: foreign.score, samples: foreign.samples, cards },
  };
}

/** Scores a worker's summed foreign record, for `blendWithReputation`. */
export function foreignScore(stats: WorkerOutcomeStats | undefined): WorkerScore | null {
  if (!stats || stats.judged <= 0) return null;
  return scoreWorker(stats);
}
