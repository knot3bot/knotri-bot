import type { KnotriHandoff } from "@rakazo/contracts";
import type { Prisma } from "../generated/prisma/client.js";
import type { KnotriClient } from "./store.js";

/**
 * Handoffs as rows. The envelope is stored whole, so a receiver can be handed the exact document
 * that was issued; the digest lets a reader compare it with the parent's plan without trusting
 * either the row or the channel it arrived through.
 */

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

export async function insertHandoff(
  client: KnotriClient,
  input: {
    id: string;
    spaceId: string;
    parentTaskId: string;
    childTaskId: string;
    objective: string;
    stepIds: string[];
    envelope: unknown;
    envelopeDigest: string;
    createdAt: string;
    expiresAt: string;
  },
): Promise<KnotriHandoff> {
  const row = await client.knotriHandoff.create({
    data: {
      id: input.id,
      spaceId: input.spaceId,
      parentTaskId: input.parentTaskId,
      childTaskId: input.childTaskId,
      objective: input.objective,
      stepIds: input.stepIds,
      envelope: json(input.envelope),
      envelopeDigest: input.envelopeDigest,
      createdAt: new Date(input.createdAt),
      expiresAt: new Date(input.expiresAt),
    },
  });
  return toHandoff(row);
}

export async function listHandoffs(
  client: KnotriClient,
  input: { spaceId: string; taskId: string; limit?: number },
): Promise<KnotriHandoff[]> {
  const rows = await client.knotriHandoff.findMany({
    where: { spaceId: input.spaceId, parentTaskId: input.taskId },
    orderBy: { createdAt: "desc" },
    take: input.limit ?? 50,
  });
  return rows.map(toHandoff);
}

function toHandoff(row: {
  id: string;
  spaceId: string;
  parentTaskId: string;
  childTaskId: string;
  objective: string;
  stepIds: string[];
  envelopeDigest: string;
  createdAt: Date;
  expiresAt: Date;
}): KnotriHandoff {
  return {
    id: row.id,
    spaceId: row.spaceId,
    parentTaskId: row.parentTaskId,
    childTaskId: row.childTaskId,
    objective: row.objective,
    stepIds: row.stepIds,
    envelopeDigest: row.envelopeDigest,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}
