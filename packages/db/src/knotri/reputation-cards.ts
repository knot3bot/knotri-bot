import type { KnotriClient } from "./store.js";

/**
 * Cards from other deployments.
 *
 * A row is a document plus the verdict this deployment reached about it. The body stays exactly as
 * it arrived: verification is cheap, but a re-verification that used our own summary of the card
 * would be checking our arithmetic instead of the issuer's claim.
 *
 * Nothing here decides whether a card counts. `trusted` is what the import concluded, kept as a
 * note of that moment; what actually counts is decided when a ranking is read, against the keys in
 * force then — an expired or withdrawn vouch has to stop counting by itself.
 */

export type ReputationCardRow = {
  id: string;
  issuer: string;
  keyId: string;
  digest: string;
  trusted: boolean;
  workers: number;
  windowFrom: string;
  windowTo: string;
  generatedAt: string;
  importedBy: string;
  importedAt: string;
  /** Set when a person withdrew the card. A revoked card never enters scoring. */
  revokedAt: string | null;
  revokedBy: string | null;
  revokedReason: string | null;
  body: unknown;
};

const toRow = (row: {
  id: string;
  issuer: string;
  keyId: string;
  digest: string;
  trusted: boolean;
  workers: number;
  windowFrom: Date;
  windowTo: Date;
  generatedAt: Date;
  importedBy: string;
  importedAt: Date;
  revokedAt: Date | null;
  revokedBy: string | null;
  revokedReason: string | null;
  body: unknown;
}): ReputationCardRow => ({
  id: row.id,
  issuer: row.issuer,
  keyId: row.keyId,
  digest: row.digest,
  trusted: row.trusted,
  workers: row.workers,
  windowFrom: row.windowFrom.toISOString(),
  windowTo: row.windowTo.toISOString(),
  generatedAt: row.generatedAt.toISOString(),
  importedBy: row.importedBy,
  importedAt: row.importedAt.toISOString(),
  revokedAt: row.revokedAt?.toISOString() ?? null,
  revokedBy: row.revokedBy,
  revokedReason: row.revokedReason,
  body: row.body,
});

export async function listReputationCards(
  client: KnotriClient,
  input: { spaceId: string; excludeRevoked?: boolean },
): Promise<ReputationCardRow[]> {
  const rows = await client.knotriReputationCard.findMany({
    where: {
      spaceId: input.spaceId,
      // A card this Space refused is kept and shown, and never counted. Whether a *trusted* card
      // counts is decided when the ranking is read, from the keys in force at that moment.
      ...(input.excludeRevoked ? { revokedAt: null } : {}),
    },
    orderBy: { importedAt: "desc" },
  });
  return rows.map(toRow);
}

/**
 * The same claim arriving twice is one vote, not two. Returns the existing row so the caller can say
 * "already had it" instead of inventing a second import.
 */
export async function findReputationCard(
  client: KnotriClient,
  input: { spaceId: string; digest: string },
): Promise<ReputationCardRow | null> {
  const row = await client.knotriReputationCard.findFirst({
    where: { spaceId: input.spaceId, digest: input.digest },
  });
  return row ? toRow(row) : null;
}

export async function insertReputationCard(
  client: KnotriClient,
  input: {
    id: string;
    spaceId: string;
    issuer: string;
    keyId: string;
    digest: string;
    trusted: boolean;
    workers: number;
    windowFrom: string;
    windowTo: string;
    generatedAt: string;
    importedBy: string;
    importedAt: string;
    body: unknown;
  },
): Promise<void> {
  await client.knotriReputationCard.create({
    data: {
      id: input.id,
      spaceId: input.spaceId,
      issuer: input.issuer,
      keyId: input.keyId,
      digest: input.digest,
      trusted: input.trusted,
      workers: input.workers,
      windowFrom: new Date(input.windowFrom),
      windowTo: new Date(input.windowTo),
      generatedAt: new Date(input.generatedAt),
      importedBy: input.importedBy,
      importedAt: new Date(input.importedAt),
      // Prisma's JSON input type is structural; the value is a parsed document, not a cast.
      body: input.body as never,
    },
  });
}

/**
 * Records that a card this Space already holds now checks out.
 *
 * Without this, a card imported before its issuer's key was configured would stay untrusted
 * forever: the digest is already present, so importing it again would be a no-op. Re-import is the
 * natural way an operator retries after fixing the key, so it has to have somewhere to land.
 */
export async function setReputationCardTrust(
  client: KnotriClient,
  input: { spaceId: string; digest: string; trusted: boolean },
): Promise<void> {
  await client.knotriReputationCard.updateMany({
    where: { spaceId: input.spaceId, digest: input.digest },
    data: { trusted: input.trusted },
  });
}

/**
 * Records that this Space refuses the claim.
 *
 * `updateMany` with `revokedAt: null` in the filter, so a second revocation comes back as zero
 * rather than silently replacing the first person's reason with the second one's. The row stays:
 * "a signed card this Space will not count, and here is who said so" is a more useful fact than an
 * absence.
 */
export async function revokeReputationCard(
  client: KnotriClient,
  input: { spaceId: string; digest: string; revokedBy: string; reason: string; revokedAt: string },
): Promise<number> {
  const result = await client.knotriReputationCard.updateMany({
    where: { spaceId: input.spaceId, digest: input.digest, revokedAt: null },
    data: {
      revokedAt: new Date(input.revokedAt),
      revokedBy: input.revokedBy,
      revokedReason: input.reason,
    },
  });
  return result.count;
}
