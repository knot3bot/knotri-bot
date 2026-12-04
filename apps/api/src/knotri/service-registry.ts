import type { KnotriService, KnotriServiceOptions } from "./service.js";
import { createKnotriService } from "./service.js";

/**
 * One service per database client, not per request: a request-scoped service would lose the
 * in-flight kernels and with them the ability to poll or cancel a dispatched task.
 *
 * It lives outside the router because the restart recovery pass needs the same instance: two
 * instances would keep two sets of kernels and poll every run twice.
 */
const services = new WeakMap<object, KnotriService>();

export function knotriServiceFor(prisma: KnotriServiceOptions["prisma"]): KnotriService {
  const existing = services.get(prisma);
  if (existing) return existing;
  // Supervision is on in the deployment and off in unit tests, which drive `collect` themselves.
  const created = createKnotriService({ prisma, autoCollect: true });
  services.set(prisma, created);
  return created;
}
