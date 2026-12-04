import type { KnotriCovenantVersion } from "@rakazo/contracts";
import type { KnotriClient } from "./store.js";
import { toCovenant } from "./store.js";

/**
 * The policy pack in force for a Space, if any has been published.
 *
 * A policy lives in the covenant table under its own scope rather than in a table of its own: it is
 * the same kind of document as a covenant (versioned, digested, immutable), it takes part in the
 * same merge, and a second table would only duplicate the versioning rules.
 */
export async function getActiveSpacePolicy(
  client: KnotriClient,
  input: { spaceId: string },
): Promise<KnotriCovenantVersion | null> {
  const row = await client.knotriCovenant.findFirst({
    // No name filter: the partial unique index allows one active `org` row per Space, so asking for
    // the active one is unambiguous and the name stays a label rather than a lookup key.
    where: { spaceId: input.spaceId, scope: "org", status: "active" },
  });
  return row ? toCovenant(row) : null;
}
