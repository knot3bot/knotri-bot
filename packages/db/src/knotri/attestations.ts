import type { KnotriClient } from "./store.js";

/**
 * Vouches this Space holds for other deployments' keys.
 *
 * A row is the document plus what this Space did with it (imported, or refused). Nothing here
 * decides whether a vouch counts: the effective key list is resolved at read time from the bodies
 * and the deployment's configured keys, so an expired or revoked vouch stops adding a key the moment
 * it should rather than when somebody remembers to update a column.
 */

export type ReputationAttestationRow = {
  id: string;
  subjectIssuer: string;
  subjectKeyId: string;
  attesterIssuer: string;
  attesterKeyId: string;
  digest: string;
  scope: string;
  expiresAt: string;
  issuedAt: string;
  importedBy: string;
  importedAt: string;
  revokedAt: string | null;
  revokedBy: string | null;
  revokedReason: string | null;
  body: unknown;
};

type AttestationRecord = {
  id: string;
  subjectIssuer: string;
  subjectKeyId: string;
  attesterIssuer: string;
  attesterKeyId: string;
  digest: string;
  scope: string;
  expiresAt: Date;
  issuedAt: Date;
  importedBy: string;
  importedAt: Date;
  revokedAt: Date | null;
  revokedBy: string | null;
  revokedReason: string | null;
  body: unknown;
};

const toRow = (row: AttestationRecord): ReputationAttestationRow => ({
  id: row.id,
  subjectIssuer: row.subjectIssuer,
  subjectKeyId: row.subjectKeyId,
  attesterIssuer: row.attesterIssuer,
  attesterKeyId: row.attesterKeyId,
  digest: row.digest,
  scope: row.scope,
  expiresAt: row.expiresAt.toISOString(),
  issuedAt: row.issuedAt.toISOString(),
  importedBy: row.importedBy,
  importedAt: row.importedAt.toISOString(),
  revokedAt: row.revokedAt?.toISOString() ?? null,
  revokedBy: row.revokedBy,
  revokedReason: row.revokedReason,
  body: row.body,
});

export async function listReputationAttestations(
  client: KnotriClient,
  input: { spaceId: string },
): Promise<ReputationAttestationRow[]> {
  const rows = await client.knotriReputationAttestation.findMany({
    where: { spaceId: input.spaceId },
    orderBy: { importedAt: "desc" },
  });
  return rows.map(toRow);
}

export async function findReputationAttestation(
  client: KnotriClient,
  input: { spaceId: string; digest: string },
): Promise<ReputationAttestationRow | null> {
  const row = await client.knotriReputationAttestation.findFirst({
    where: { spaceId: input.spaceId, digest: input.digest },
  });
  return row ? toRow(row) : null;
}

export async function insertReputationAttestation(
  client: KnotriClient,
  input: {
    id: string;
    spaceId: string;
    subjectIssuer: string;
    subjectKeyId: string;
    attesterIssuer: string;
    attesterKeyId: string;
    digest: string;
    scope: string;
    expiresAt: string;
    issuedAt: string;
    importedBy: string;
    importedAt: string;
    body: unknown;
  },
): Promise<void> {
  await client.knotriReputationAttestation.create({
    data: {
      id: input.id,
      spaceId: input.spaceId,
      subjectIssuer: input.subjectIssuer,
      subjectKeyId: input.subjectKeyId,
      attesterIssuer: input.attesterIssuer,
      attesterKeyId: input.attesterKeyId,
      digest: input.digest,
      scope: input.scope,
      expiresAt: new Date(input.expiresAt),
      issuedAt: new Date(input.issuedAt),
      importedBy: input.importedBy,
      importedAt: new Date(input.importedAt),
      // Prisma's JSON input type is structural; the value is a parsed document, not a cast.
      body: input.body as never,
    },
  });
}

/**
 * Withdraws a vouch.
 *
 * `revokedAt: null` in the filter, so a second refusal comes back as zero rather than replacing the
 * first person's reason with the second one's. Withdrawing a vouch is not the same as withdrawing
 * the cards it let in: those stay, they simply stop being trusted when the key leaves the list.
 */
export async function revokeReputationAttestation(
  client: KnotriClient,
  input: { spaceId: string; digest: string; revokedBy: string; reason: string; revokedAt: string },
): Promise<number> {
  const result = await client.knotriReputationAttestation.updateMany({
    where: { spaceId: input.spaceId, digest: input.digest, revokedAt: null },
    data: {
      revokedAt: new Date(input.revokedAt),
      revokedBy: input.revokedBy,
      revokedReason: input.reason,
    },
  });
  return result.count;
}
