import * as z from "zod";

export const TaskStateSchema = z.enum([
  "drafted",
  "planned",
  "blocked",
  "dispatched",
  "executing",
  "awaiting_human",
  "verifying",
  "harmonized",
  "repaired",
  "dissonant",
  "cancelled",
  "failed",
]);
export type TaskState = z.infer<typeof TaskStateSchema>;

export const TaskEventSchema = z.enum([
  "plan",
  /** The person replaced the plan. Only a task that has not reached an executor can take one. */
  "revise",
  "dispatch",
  "block",
  "start",
  "await_human",
  "resume",
  "finish",
  "harmonize",
  "repair",
  "dissonate",
  "retry",
  "fail",
  "cancel",
]);
export type TaskEvent = z.infer<typeof TaskEventSchema>;

/** Explicit, total transition table. An event that is not listed here is a bug, not a no-op. */
const TRANSITIONS: Record<TaskState, Partial<Record<TaskEvent, TaskState>>> = {
  drafted: { plan: "planned", cancel: "cancelled", fail: "failed" },
  planned: {
    revise: "planned",
    dispatch: "dispatched",
    block: "blocked",
    await_human: "awaiting_human",
    cancel: "cancelled",
    fail: "failed",
  },
  blocked: { revise: "planned", dispatch: "dispatched", cancel: "cancelled", fail: "failed" },
  dispatched: {
    start: "executing",
    await_human: "awaiting_human",
    finish: "verifying",
    fail: "failed",
    cancel: "cancelled",
  },
  executing: {
    await_human: "awaiting_human",
    finish: "verifying",
    fail: "failed",
    cancel: "cancelled",
  },
  awaiting_human: {
    // Also reachable before a dispatch, when the gate wants a yes first. The kernel refuses a
    // revision once a run exists, because that plan is already being followed somewhere.
    revise: "planned",
    dispatch: "dispatched",
    resume: "executing",
    block: "blocked",
    finish: "verifying",
    fail: "failed",
    cancel: "cancelled",
  },
  verifying: {
    harmonize: "harmonized",
    repair: "repaired",
    dissonate: "dissonant",
    fail: "failed",
    cancel: "cancelled",
  },
  harmonized: {},
  repaired: { dispatch: "dispatched", retry: "planned", cancel: "cancelled", fail: "failed" },
  dissonant: { retry: "planned", cancel: "cancelled" },
  failed: { retry: "planned", cancel: "cancelled" },
  cancelled: {},
};

export class IllegalTransitionError extends Error {
  constructor(
    readonly from: TaskState,
    readonly event: TaskEvent,
  ) {
    super(`Cannot apply ${event} to a task in ${from}`);
    this.name = "IllegalTransitionError";
  }
}

export function canTransition(from: TaskState, event: TaskEvent): boolean {
  return TRANSITIONS[from][event] !== undefined;
}

export function transition(from: TaskState, event: TaskEvent): TaskState {
  const next = TRANSITIONS[from][event];
  if (!next) throw new IllegalTransitionError(from, event);
  return next;
}

export function isTerminal(state: TaskState): boolean {
  return state === "harmonized" || state === "cancelled";
}
