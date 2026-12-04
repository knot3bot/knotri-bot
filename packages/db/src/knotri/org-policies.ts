import type { KnotriClient } from "./store.js";
import { jsonColumn } from "./store.js";

/**
 * The organization's policy pack: one document, one version chain, one active row.
 *
 * It mirrors the Space policy store on purpose. A reader of either can ask the same three
 * questions — what is in force, what came before it, what replaced it — and the answers mean the
 * same thing. The difference is the key: an organization, not a Space.
 */
export type KnotriOrgPolicyRow = {
  id: string;
  organizationId: string;
  publishedBySpaceId: string;
  version: number;
  digest: string;
  body: unknown;
  status: string;
  supersedesId: string | null;
  createdBy: string;
  createdAt: string;
};

type Row = {
  id: string;
  organizationId: string;
  publishedBySpaceId: string;
  version: number;
  digest: string;
  body: unknown;
  status: string;
  supersedesId: string | null;
  createdBy: string;
  createdAt: Date;
};

function toRow(row: Row): KnotriOrgPolicyRow {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

export async function getActiveOrgPolicy(
  client: KnotriClient,
  input: { organizationId: string },
): Promise<KnotriOrgPolicyRow | null> {
  const row = await client.knotriOrgPolicy.findFirst({
    where: { organizationId: input.organizationId, status: "active" },
  });
  return row ? toRow(row) : null;
}

export async function listOrgPolicyVersions(
  client: KnotriClient,
  input: { organizationId: string; limit?: number },
): Promise<KnotriOrgPolicyRow[]> {
  const rows = await client.knotriOrgPolicy.findMany({
    where: { organizationId: input.organizationId },
    orderBy: { version: "desc" },
    take: input.limit ?? 100,
  });
  return rows.map(toRow);
}

export async function insertOrgPolicyVersion(
  client: KnotriClient,
  input: {
    id: string;
    organizationId: string;
    publishedBySpaceId: string;
    version: number;
    digest: string;
    body: unknown;
    status: string;
    supersedesId: string | null;
    createdBy: string;
  },
): Promise<KnotriOrgPolicyRow> {
  const row = await client.knotriOrgPolicy.create({
    data: {
      id: input.id,
      organizationId: input.organizationId,
      publishedBySpaceId: input.publishedBySpaceId,
      version: input.version,
      digest: input.digest,
      body: jsonColumn(input.body),
      status: input.status,
      supersedesId: input.supersedesId,
      createdBy: input.createdBy,
    },
  });
  return toRow(row);
}

/**
 * Marks the previous version as replaced. The old row keeps its body, digest and version: a task
 * that froze last month quotes the digest it ran under, and that row has to keep answering.
 */
export async function supersedeOrgPolicy(
  client: KnotriClient,
  input: { previousId: string },
): Promise<void> {
  await client.knotriOrgPolicy.updateMany({
    where: { id: input.previousId, status: "active" },
    data: { status: "superseded" },
  });
}
