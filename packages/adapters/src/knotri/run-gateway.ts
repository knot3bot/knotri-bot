import type { Db } from "@rakazo/db";

/**
 * The narrow slice of Rakazo an in-process dispatch needs. Everything here is a fact the kernel
 * cannot invent: the run that was started, how it ended, what effects it caused, which files it
 * produced, and what step events it emitted.
 *
 * The gateway never decides a verdict. It only reads what happened.
 */

export type RakazoEffectSnapshot = {
  id: string;
  kind: string;
  status: string;
  reviewDecision: string | null;
  reviewReason: string | null;
  request: unknown;
  createdAt: string;
};

export type RakazoArtifactSnapshot = {
  id: string;
  name: string;
  mimeType: string;
  hash: string;
  size: number;
  createdAt: string;
};

export type RakazoEventSnapshot = {
  type: string;
  payload: unknown;
  createdAt: string;
};

export type RakazoRunSnapshot = {
  runId: string;
  status: string;
  error: string | null;
  startedAt: string | null;
  completedAt: string | null;
  holdReason: "input" | "takeover" | null;
  effects: RakazoEffectSnapshot[];
  artifacts: RakazoArtifactSnapshot[];
  events: RakazoEventSnapshot[];
};

export type StartRunInput = {
  spaceId: string;
  botId: string;
  threadId: string;
  userId: string;
  prompt: string;
};

export type StartedRun = { runId: string; taskId: string };

export type KnotriRunGateway = {
  start(input: StartRunInput): Promise<StartedRun>;
  snapshot(runId: string): Promise<RakazoRunSnapshot | null>;
  cancel(runId: string): Promise<void>;
};

/** Statuses after which nothing more will happen to the run. */
const TERMINAL = new Set(["completed", "failed", "cancelled", "settled", "aborted"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export type RunGatewayClient = Pick<
  Db,
  "task" | "run" | "externalEffect" | "artifact" | "event" | "$transaction"
>;

/**
 * Starts a run by writing the same two rows the chat path writes, then leaving it to the worker's
 * existing queue. Nothing new schedules work; KNOTRI only records which run it owns.
 */
export function createRakazoRunGateway(client: RunGatewayClient): KnotriRunGateway {
  return {
    async start(input: StartRunInput): Promise<StartedRun> {
      return client.$transaction(async (tx) => {
        const task = await tx.task.create({
          data: {
            spaceId: input.spaceId,
            botId: input.botId,
            threadId: input.threadId,
            userId: input.userId,
            prompt: input.prompt,
            status: "queued",
          },
          select: { id: true },
        });
        const run = await tx.run.create({
          data: {
            spaceId: input.spaceId,
            botId: input.botId,
            threadId: input.threadId,
            taskId: task.id,
            userId: input.userId,
            status: "queued",
            trigger: "created",
          },
          select: { id: true },
        });
        return { runId: run.id, taskId: task.id };
      });
    },

    async snapshot(runId: string): Promise<RakazoRunSnapshot | null> {
      const run = await client.run.findUnique({
        where: { id: runId },
        select: {
          id: true,
          status: true,
          error: true,
          startedAt: true,
          completedAt: true,
        },
      });
      if (!run) return null;

      const [effects, artifacts, events] = await Promise.all([
        client.externalEffect.findMany({
          where: { runId },
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            kind: true,
            status: true,
            reviewDecision: true,
            reviewReason: true,
            request: true,
            createdAt: true,
          },
        }),
        client.artifact.findMany({
          where: { runId },
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            name: true,
            mimeType: true,
            hash: true,
            size: true,
            createdAt: true,
          },
        }),
        client.event.findMany({
          where: { runId },
          orderBy: { seq: "asc" },
          select: { type: true, payload: true, createdAt: true },
        }),
      ]);

      return {
        runId: run.id,
        status: run.status,
        error: run.error,
        startedAt: run.startedAt?.toISOString() ?? null,
        completedAt: run.completedAt?.toISOString() ?? null,
        holdReason:
          run.status === "waiting_input"
            ? "input"
            : run.status === "waiting_takeover"
              ? "takeover"
              : null,
        effects: effects.map((effect) => ({
          id: effect.id,
          kind: effect.kind,
          status: effect.status,
          reviewDecision: effect.reviewDecision,
          reviewReason: effect.reviewReason,
          request: effect.request,
          createdAt: effect.createdAt.toISOString(),
        })),
        artifacts: artifacts.map((artifact) => ({
          id: artifact.id,
          name: artifact.name,
          mimeType: artifact.mimeType,
          hash: artifact.hash,
          size: artifact.size,
          createdAt: artifact.createdAt.toISOString(),
        })),
        events: events.map((event) => ({
          type: event.type,
          payload: event.payload,
          createdAt: event.createdAt.toISOString(),
        })),
      };
    },

    async cancel(runId: string): Promise<void> {
      await client.run.updateMany({
        where: { id: runId, status: { notIn: [...TERMINAL] } },
        data: { status: "cancelled", completedAt: new Date() },
      });
    },
  };
}

/** Exposed for the worker's own mapping: a run the executor will never move again. */
export function isTerminalRunStatus(status: string): boolean {
  return TERMINAL.has(status);
}

/** The tool name an effect names, when its request carries one. */
export function effectToolName(effect: RakazoEffectSnapshot): string | null {
  if (!isRecord(effect.request)) return null;
  const name = effect.request.toolName ?? effect.request.name ?? effect.request.tool;
  return typeof name === "string" && name.length > 0 ? name : null;
}
