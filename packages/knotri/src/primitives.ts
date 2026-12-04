import { createHash } from "node:crypto";
import * as z from "zod";

/** Any identifier in the kernel. Small, opaque, never parsed by the kernel. */
export const Id = z.string().min(1);
export type Id = z.infer<typeof Id>;

/** Every timestamp crossing a kernel boundary is an ISO date with an offset. */
export const IsoDate = z.string().datetime({ offset: true });
export type IsoDate = z.infer<typeof IsoDate>;

/** How much damage a worker or a step can do if it goes wrong. */
export const RiskClassSchema = z.enum(["low", "medium", "high"]);
export type RiskClass = z.infer<typeof RiskClassSchema>;

const RISK_ORDER: Record<RiskClass, number> = { low: 0, medium: 1, high: 2 };

export function maxRisk(left: RiskClass, right: RiskClass): RiskClass {
  return RISK_ORDER[left] >= RISK_ORDER[right] ? left : right;
}

export function riskAtLeast(actual: RiskClass, required: RiskClass): boolean {
  return RISK_ORDER[actual] >= RISK_ORDER[required];
}

/** True when the action is riskier than the level a covenant lets run unattended. */
export function riskExceeds(actual: RiskClass, ceiling: RiskClass): boolean {
  return RISK_ORDER[actual] > RISK_ORDER[ceiling];
}

/**
 * Stable JSON for hashing: keys sorted, arrays in order, undefined dropped.
 * Two structurally equal covenants must produce the same digest on any machine.
 */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const body = entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
  return `{${body.join(",")}}`;
}

/** Content address of a kernel value. Prefixed so a bare hex string is never mistaken for one. */
export function digestOf(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`;
}

/** Small sha256 over a text body, for artifact integrity checks. */
export function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
