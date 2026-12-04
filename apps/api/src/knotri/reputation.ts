import type {
  KnotriReputationCard,
  KnotriReputationCardSummary,
  KnotriReputationImport,
} from "@rakazo/contracts";
import type { KnotriClient, ReputationCardRow } from "@rakazo/db";
import {
  findReputationCard,
  insertReputationCard,
  listReputationCards,
  readJsonColumn,
  revokeReputationCard,
  setReputationCardTrust,
} from "@rakazo/db";
import type { ReputationSigner, WorkerOutcomeStats, WorkerScore } from "@rakazo/knotri";
import {
  buildReputationCard,
  foreignScore,
  foreignTable,
  ReputationCardSchema,
  signReputationCard,
  verifyReputationCard,
} from "@rakazo/knotri";
import type { EffectiveTrust } from "./attestations.js";
import { noteKnotriAudit } from "./audit-journal.js";
import { KnotriConflictError, KnotriNotFoundError } from "./errors.js";
import type { PeerNotifier } from "./peer-notifications.js";

/**
 * Reputation that crosses a deployment border.
 *
 * Two questions, deliberately answered by two different documents:
 *
 * - *What did our workers do?* Answered from our own verdicts, per Space, and cut into a card that
 *   is signed and stripped of anything but counts.
 * - *What did somebody else's workers do?* Answered only by cards whose signature checks out
 *   against a key this deployment listed, and only as a weighted nudge to a ranking — never as a
 *   quarantine, because taking a worker out of rotation is this deployment's decision to make.
 */

type Actor = { userId: string; spaceId: string };

export type ReputationOptions = {
  prisma: KnotriClient;
  now: () => string;
  ids: (prefix: string) => string;
  signer: ReputationSigner;
  /**
   * The keys this Space may check a card against, resolved per read: what the deployment configured
   * plus every key a live vouch names. Passed in rather than read here so this module never has to
   * know how trust is stored.
   */
  resolveTrust: (spaceId: string) => Promise<EffectiveTrust>;
  /** Counted outcomes for one Space over a window, from the same read the router uses. */
  loadStats: (
    spaceId: string,
    windowDays: number,
  ) => Promise<{ stats: WorkerOutcomeStats[]; since: string }>;
  /** The scoring window an export defaults to, so a card and a ranking describe the same period. */
  defaultWindowDays: number;
  /** Tells the issuer that its card was refused, so its record is not silently ignored. */
  notify?: PeerNotifier;
};

/** Problems that mean the document is not merely unproven but internally false. */
function isStructural(problem: string): boolean {
  return (
    problem.startsWith("reputation_digest_mismatch") ||
    problem.startsWith("reputation_counts_inconsistent") ||
    problem.startsWith("reputation_ended_inconsistent") ||
    problem.startsWith("reputation_below_floor")
  );
}

/** Who made this key count, when it was not this deployment's own configuration. */
function attestedByOf(
  trust: EffectiveTrust,
  keyId: string,
): KnotriReputationCardSummary["attestedBy"] {
  const vouch = trust.via[keyId];
  if (!vouch) return null;
  return {
    issuer: vouch.attester.issuer,
    keyId: vouch.attester.keyId,
    digest: vouch.digest,
    expiresAt: vouch.expiresAt,
  };
}

function summaryOf(
  row: ReputationCardRow,
  problems: readonly string[],
  trust: EffectiveTrust,
): KnotriReputationCardSummary {
  return {
    id: row.id,
    issuer: row.issuer,
    keyId: row.keyId,
    digest: row.digest,
    // Recomputed on every read: expired or withdrawn vouches have to stop counting by themselves.
    trusted: problems.length === 0,
    workers: row.workers,
    window: { from: row.windowFrom, to: row.windowTo },
    generatedAt: row.generatedAt,
    importedBy: row.importedBy,
    importedAt: row.importedAt,
    problems: [...problems],
    revocation: row.revokedAt
      ? {
          at: row.revokedAt,
          by: row.revokedBy ?? "unknown",
          reason: row.revokedReason ?? "unspecified",
        }
      : null,
    attestedBy: attestedByOf(trust, row.keyId),
  };
}

/** The document as it was stored. A row written by us should always parse; when it does not, it is
 * left out of scoring rather than guessed at, and the reader logs which row. */
function cardOf(row: ReputationCardRow): KnotriReputationCard | null {
  return readJsonColumn(
    ReputationCardSchema.nullable(),
    row.body,
    { table: "knotri_reputation_cards", column: "body", id: row.id },
    { fallback: null },
  );
}

/**
 * The foreign half of every worker's score in one Space.
 *
 * Only cards that check out against the keys this Space trusts *right now* are read, and each card
 * is counted once because `(spaceId, digest)` is unique: importing the same claim twice moves
 * nothing. Verification happens here rather than at import for one reason: whether a key is trusted
 * can change afterwards — a vouch arrives, lapses, or is withdrawn — and a number that keeps counting
 * a lapsed vouch would be the least defensible number on the screen.
 */
export async function foreignScores(
  prisma: KnotriClient,
  input: { spaceId: string; trust: EffectiveTrust },
): Promise<{
  scores: Record<string, WorkerScore>;
  cardCounts: Record<string, number>;
  cards: number;
}> {
  const rows = await listReputationCards(prisma, {
    spaceId: input.spaceId,
    excludeRevoked: true,
  });
  const cards = rows
    .map(cardOf)
    .filter((card): card is KnotriReputationCard => card !== null)
    .filter((card) => verifyReputationCard(card, input.trust.keys).valid);
  if (cards.length === 0) return { scores: {}, cardCounts: {}, cards: 0 };

  const table = foreignTable(cards);
  const scores: Record<string, WorkerScore> = {};
  for (const nodeId of Object.keys(table)) {
    const score = foreignScore(table[nodeId]);
    if (score) scores[nodeId] = score;
  }

  const cardCounts: Record<string, number> = {};
  for (const card of cards) {
    for (const worker of card.workers) {
      cardCounts[worker.nodeId] = (cardCounts[worker.nodeId] ?? 0) + 1;
    }
  }
  return { scores, cardCounts, cards: cards.length };
}

export function createReputation(options: ReputationOptions) {
  const { prisma, now, ids, signer } = options;

  /** Re-verifies a stored row against the keys this Space trusts *now*. */
  function problemsOf(row: ReputationCardRow, trust: EffectiveTrust): string[] {
    const card = cardOf(row);
    if (!card) return ["reputation_body_unreadable"];
    return verifyReputationCard(card, trust.keys).problems;
  }

  return {
    /**
     * Cuts a card for the chosen window.
     *
     * The card is a document, not a download: the operator carries it to the other deployment over
     * whatever channel the two of them already trust. That is also why it is signed — the channel is
     * the part neither side controls.
     */
    async export(
      actor: Actor,
      input: { windowDays?: number },
    ): Promise<{ card: KnotriReputationCard; omitted: number; since: string }> {
      const windowDays = input.windowDays ?? options.defaultWindowDays;
      const { stats, since } = await options.loadStats(actor.spaceId, windowDays);
      const generatedAt = now();
      const { card, omitted } = buildReputationCard({
        issuer: signer.issuer,
        keyId: signer.keyId,
        window: { from: since, to: generatedAt },
        generatedAt,
        stats,
      });
      const signed = signReputationCard(card, signer);

      // The card's digest names the claim, so re-exporting an unchanged card writes one row.
      await noteKnotriAudit(actor, {
        id: `knotri:reputation:export:${signed.digest}`,
        action: "knotri.reputation.exported",
        target: { type: "knotri_reputation", id: signer.keyId },
        metadata: { workers: signed.workers.length, omitted, window_days: windowDays },
      });

      return { card: signed, omitted, since };
    },

    /**
     * Takes in a card.
     *
     * A document whose counts cannot all be true is refused outright: that is not a peer we happened
     * not to trust yet, it is a document contradicting itself. A card that is merely unsigned or
     * from an unknown key is kept and marked untrusted — visible to whoever has to decide whether to
     * add the key, and silent in the ranking until they do.
     */
    async import(
      actor: Actor,
      input: { card: KnotriReputationCard },
    ): Promise<KnotriReputationImport> {
      const trust = await options.resolveTrust(actor.spaceId);
      const verdict = verifyReputationCard(input.card, trust.keys);
      const structural = verdict.problems.filter(isStructural);
      if (structural.length > 0) {
        throw new KnotriConflictError(
          `Reputation card is not self-consistent: ${structural.join(", ")}`,
        );
      }

      const existing = await findReputationCard(prisma, {
        spaceId: actor.spaceId,
        digest: input.card.digest,
      });
      if (existing) {
        // A refusal outranks a signature. Without this, the natural retry after adding a key would
        // be a way to undo a decision somebody made on grounds the card cannot see.
        if (existing.revokedAt) {
          return { added: false, summary: summaryOf(existing, verdict.problems, trust) };
        }
        // The card is already here, and now it checks out. The row's flag is a note of what the
        // import concluded; what actually makes it count is the key being trusted at read time.
        if (verdict.trusted && !existing.trusted) {
          await setReputationCardTrust(prisma, {
            spaceId: actor.spaceId,
            digest: input.card.digest,
            trusted: true,
          });
          await noteKnotriAudit(actor, {
            id: `knotri:reputation:trusted:${input.card.digest}`,
            action: "knotri.reputation.trusted",
            target: { type: "knotri_reputation", id: existing.id },
            metadata: { issuer: existing.issuer, key_id: existing.keyId },
          });
        }
        return {
          added: false,
          summary: summaryOf({ ...existing, trusted: verdict.trusted }, verdict.problems, trust),
        };
      }

      const id = ids("krc");
      const importedAt = now();
      await insertReputationCard(prisma, {
        id,
        spaceId: actor.spaceId,
        issuer: input.card.issuer,
        keyId: input.card.keyId,
        digest: input.card.digest,
        trusted: verdict.trusted,
        workers: input.card.workers.length,
        windowFrom: input.card.window.from,
        windowTo: input.card.window.to,
        generatedAt: input.card.generatedAt,
        importedBy: actor.userId,
        importedAt,
        body: input.card,
      });
      await noteKnotriAudit(actor, {
        id: `knotri:reputation:imported:${input.card.digest}`,
        action: "knotri.reputation.imported",
        target: { type: "knotri_reputation", id },
        metadata: {
          issuer: input.card.issuer,
          key_id: input.card.keyId,
          trusted: verdict.trusted,
          workers: input.card.workers.length,
        },
      });

      return {
        added: true,
        summary: {
          id,
          issuer: input.card.issuer,
          keyId: input.card.keyId,
          digest: input.card.digest,
          trusted: verdict.trusted,
          workers: input.card.workers.length,
          window: { from: input.card.window.from, to: input.card.window.to },
          generatedAt: input.card.generatedAt,
          importedBy: actor.userId,
          importedAt,
          // A card arriving for the first time is, by definition, not refused yet.
          problems: verdict.problems,
          revocation: null,
          attestedBy: attestedByOf(trust, input.card.keyId),
        },
      };
    },

    /** Every card this Space holds, with the verdict as of now rather than as of import. */
    async list(spaceId: string): Promise<{ items: KnotriReputationCardSummary[] }> {
      const trust = await options.resolveTrust(spaceId);
      const rows = await listReputationCards(prisma, { spaceId });
      return { items: rows.map((row) => summaryOf(row, problemsOf(row, trust), trust)) };
    },

    /**
     * Withdraws a card.
     *
     * Revoking an untrusted card is allowed on purpose. "No key here can check this" and "we do not
     * want this counted even if one could" are different statements, and only the second one is a
     * decision that has to survive a later key change.
     */
    async revoke(
      actor: Actor,
      input: { digest: string; reason: string },
    ): Promise<KnotriReputationCardSummary> {
      const existing = await findReputationCard(prisma, {
        spaceId: actor.spaceId,
        digest: input.digest,
      });
      if (!existing) throw new KnotriNotFoundError(`Reputation card ${input.digest}`);
      if (existing.revokedAt) {
        throw new KnotriConflictError(`Reputation card ${input.digest} is already revoked`);
      }

      const revokedAt = now();
      const revoked = await revokeReputationCard(prisma, {
        spaceId: actor.spaceId,
        digest: input.digest,
        revokedBy: actor.userId,
        reason: input.reason,
        revokedAt,
      });
      // Zero rows means somebody else revoked it between the read and the write. Their reason is
      // the one that stands; overwriting it would erase a decision that was already made.
      if (revoked === 0) {
        throw new KnotriConflictError(`Reputation card ${input.digest} is already revoked`);
      }

      await noteKnotriAudit(actor, {
        id: `knotri:reputation:revoked:${input.digest}`,
        action: "knotri.reputation.revoked",
        target: { type: "knotri_reputation", id: existing.id },
        metadata: { issuer: existing.issuer, key_id: existing.keyId },
      });
      await options.notify?.cardRevoked({
        spaceId: actor.spaceId,
        issuer: existing.issuer,
        digest: input.digest,
        reason: input.reason,
      });

      const trust = await options.resolveTrust(actor.spaceId);
      return summaryOf(
        {
          ...existing,
          revokedAt,
          revokedBy: actor.userId,
          revokedReason: input.reason,
        },
        problemsOf(existing, trust),
        trust,
      );
    },
  };
}

export type KnotriReputation = ReturnType<typeof createReputation>;
