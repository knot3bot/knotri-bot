import * as z from "zod";
import { Id, IsoDate, RiskClassSchema } from "../primitives.js";

/** What an executor can do. A step names capabilities through its action, never a provider. */
export const CapabilitySchema = z.enum([
  "web_browse",
  "desktop_automation",
  "terminal_run",
  "file_read_write",
  "file_upload",
  "human_approval",
]);
export type Capability = z.infer<typeof CapabilitySchema>;

/** A registered execution node: what it can do and how risky it is to let it do so. */
export const WorkerDescriptorSchema = z.object({
  nodeId: Id,
  /** Provider family, for operator-facing labels and metrics only. Kernel logic never branches on it. */
  provider: z.string().min(1),
  capabilities: z.array(CapabilitySchema).min(1),
  riskClass: RiskClassSchema,
  endpoint: z.string().min(1).optional(),
  version: z.string().min(1).optional(),
  registeredAt: IsoDate.optional(),
});
export type WorkerDescriptor = z.infer<typeof WorkerDescriptorSchema>;

export function supportsAll(worker: WorkerDescriptor, required: readonly Capability[]): boolean {
  return required.every((capability) => worker.capabilities.includes(capability));
}

export function missingCapabilities(
  worker: WorkerDescriptor,
  required: readonly Capability[],
): Capability[] {
  return required.filter((capability) => !worker.capabilities.includes(capability));
}
