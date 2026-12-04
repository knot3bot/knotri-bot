import type { EffectiveCovenant } from "../covenant/schema.js";
import type { HarmonyVerdict } from "../harmony/verdict.js";
import type { SemblanceGraph } from "../semblance/schema.js";

export type ObjectMemoryEntry = {
  taskId: string;
  dispatchId: string;
  evidenceDigest: string;
  status: string;
  at: string;
};

export type SemblanceMemoryEntry = {
  taskId: string;
  revision: number;
  graph: SemblanceGraph;
  at: string;
};

export type CovenantMemoryEntry = {
  taskId: string;
  covenantId: string;
  version: number;
  objective: string;
  at: string;
};

/**
 * Three layers, three write paths. Memory is a port because V0.1 keeps it in process and V0.5
 * stores it in Postgres; a verdict never depends on what memory already holds.
 */
export type MemorySink = {
  rememberObject(entry: ObjectMemoryEntry): Promise<void>;
  rememberSemblance(entry: SemblanceMemoryEntry): Promise<void>;
  rememberCovenant(entry: CovenantMemoryEntry): Promise<void>;
};

export type MemorySnapshot = {
  object: ObjectMemoryEntry[];
  semblance: SemblanceMemoryEntry[];
  covenant: CovenantMemoryEntry[];
};

/** In-process sink for V0.1 and tests. Copies every entry, so later mutation cannot rewrite history. */
export function createMemorySink(): MemorySink & { snapshot(): MemorySnapshot } {
  const object: ObjectMemoryEntry[] = [];
  const semblance: SemblanceMemoryEntry[] = [];
  const covenant: CovenantMemoryEntry[] = [];

  return {
    async rememberObject(entry) {
      object.push({ ...entry });
    },
    async rememberSemblance(entry) {
      semblance.push({ ...entry, graph: structuredClone(entry.graph) });
    },
    async rememberCovenant(entry) {
      covenant.push({ ...entry });
    },
    snapshot() {
      return {
        object: object.map((entry) => ({ ...entry })),
        semblance: semblance.map((entry) => ({ ...entry })),
        covenant: covenant.map((entry) => ({ ...entry })),
      };
    },
  };
}

/** Settle a harmonized task into all three layers. Called only for `harmonized` verdicts. */
export async function settleVerdict(
  sink: MemorySink,
  input: {
    taskId: string;
    covenant: EffectiveCovenant;
    graph: SemblanceGraph;
    revision: number;
    verdict: HarmonyVerdict;
    dispatchId: string;
    evidenceDigest: string;
    at: string;
  },
): Promise<void> {
  await sink.rememberCovenant({
    taskId: input.taskId,
    covenantId: input.covenant.covenantId,
    version: input.covenant.version,
    objective: input.covenant.objective,
    at: input.at,
  });
  await sink.rememberSemblance({
    taskId: input.taskId,
    revision: input.revision,
    graph: input.graph,
    at: input.at,
  });
  await sink.rememberObject({
    taskId: input.taskId,
    dispatchId: input.dispatchId,
    evidenceDigest: input.evidenceDigest,
    status: input.verdict.verdict,
    at: input.at,
  });
}
