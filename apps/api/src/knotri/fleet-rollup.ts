import type {
  KnotriFleetRollup,
  KnotriReputationAttestationSummary,
  KnotriReputationCardSummary,
  KnotriWorkerPolicy,
} from "@rakazo/contracts";

/**
 * The accounting behind a borrowed score.
 *
 * The ranking blends this Space's judged outcomes with what imported cards say. The blend is a
 * number; this is the ledger. Which deployment supplied how much, whether its card still counts,
 * and whether it counts because a partner vouched for its key: a cross-deployment score nobody can
 * decompose is indistinguishable from a guess, and a revoked card that still shows up as a source
 * is worse than no explanation at all.
 *
 * Kept pure and separate from the ports: it takes what the three reads returned and adds nothing.
 */
export type FleetCardBody = {
  issuer: string;
  keyId: string;
  digest: string;
  /** The parsed claim; unreadable bodies are left out by the caller. */
  workers: readonly { nodeId: string; judged: number }[];
};

export function fleetRollupOf(input: {
  workers: readonly KnotriWorkerPolicy[];
  cards: readonly KnotriReputationCardSummary[];
  bodies: readonly FleetCardBody[];
  vouches: readonly KnotriReputationAttestationSummary[];
  /** Read once, so the expiry window and the notice window agree. */
  at: string;
}): KnotriFleetRollup {
  const summaries = new Map(input.cards.map((card) => [card.digest, card]));
  const contributions = new Map<
    string,
    {
      issuer: string;
      keyId: string;
      digest: string;
      counts: boolean;
      attestedBy: string | null;
      samples: number;
    }[]
  >();

  for (const body of input.bodies) {
    const summary = summaries.get(body.digest);
    // A card this Space refused is shown in the card list as a decision, and never as evidence.
    const counts = Boolean(summary?.trusted) && !summary?.revocation;
    for (const worker of body.workers) {
      const list = contributions.get(worker.nodeId) ?? [];
      if (list.some((entry) => entry.digest === body.digest)) continue;
      list.push({
        issuer: body.issuer,
        keyId: body.keyId,
        digest: body.digest,
        counts,
        attestedBy: summary?.attestedBy?.issuer ?? null,
        samples: worker.judged,
      });
      contributions.set(worker.nodeId, list);
    }
  }

  const soon = Date.parse(input.at) + 7 * 86_400_000;
  return {
    workers: input.workers.map((item) => ({
      nodeId: item.nodeId,
      provider: item.provider,
      riskClass: item.riskClass,
      score: item.score,
      local: {
        samples: item.samples,
        judged: item.stats.judged,
        harmonized: item.stats.harmonized,
        repaired: item.stats.repaired,
        dissonant: item.stats.dissonant,
        covenantViolations: item.stats.covenantViolations,
      },
      // `foreign` on the policy row is the borrowed part the router used. Sources explain it, so a
      // worker with a borrowed score lists who lent it; a worker with none stays null rather than
      // carrying an empty explanation.
      foreign: item.foreign
        ? {
            score: item.foreign.score,
            samples: item.foreign.samples,
            sources: (contributions.get(item.nodeId) ?? []).sort((left, right) =>
              left.issuer < right.issuer ? -1 : left.issuer > right.issuer ? 1 : 0,
            ),
          }
        : null,
      quarantined: item.quarantined,
      quarantineReason: item.quarantineReason,
    })),
    cards: {
      total: input.cards.length,
      trusted: input.cards.filter((card) => card.trusted && !card.revocation).length,
      revoked: input.cards.filter((card) => Boolean(card.revocation)).length,
      issuers: [...new Set(input.cards.map((card) => card.issuer))].sort(),
    },
    attestations: {
      total: input.vouches.length,
      active: input.vouches.filter((vouch) => vouch.trusted && !vouch.revocation).length,
      expiringSoon: input.vouches.filter(
        (vouch) => !vouch.revocation && vouch.expiringSoon && Date.parse(vouch.expiresAt) <= soon,
      ).length,
      revoked: input.vouches.filter((vouch) => Boolean(vouch.revocation)).length,
      issuers: [...new Set(input.vouches.map((vouch) => vouch.subject.issuer))].sort(),
    },
  };
}
