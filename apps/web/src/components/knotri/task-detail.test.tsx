// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type {
  KnotriGraph,
  KnotriHandoff,
  KnotriReceiptSealRecord,
  KnotriTaskDetail,
  KnotriTaskState,
  KnotriVerdict,
} from "@rakazo/contracts";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { KnotriTaskDetail as TaskDetailView } from "./task-detail";

// `<Trans>` is compiled to the runtime component by the Lingui macro, so the provider is what
// makes it render. Everything the component reads through is stood in for: the query options,
// the calls, and the clock.
vi.mock("../../lib/query/query", () => ({
  useSpaceQueries: () => ({
    knotri: {
      tasks: {
        get: {
          queryOptions: ({ input }: { input: { taskId: string } }) => ({
            queryKey: ["knotri", "task", input.taskId],
            queryFn: async () => view.current,
          }),
        },
        handoffs: {
          queryOptions: ({ input }: { input: { taskId: string } }) => ({
            queryKey: ["knotri", "handoffs", input.taskId],
            queryFn: async () => ({ items: handoffs.current }),
          }),
        },
        graphHistory: {
          queryOptions: ({ input }: { input: { taskId: string } }) => ({
            queryKey: ["knotri", "graph-history", input.taskId],
            queryFn: async () => ({ taskId: input.taskId, items: revisions.current }),
          }),
        },
      },
      receipts: {
        history: {
          queryOptions: ({ input }: { input: { taskId: string } }) => ({
            queryKey: ["knotri", "receipt-history", input.taskId],
            queryFn: async () => history.current,
          }),
        },
      },
    },
  }),
}));

const calls = vi.hoisted(() => ({
  dispatch: vi.fn(),
  approve: vi.fn(),
  retry: vi.fn(),
  cancel: vi.fn(),
  verify: vi.fn(),
  exportReceipt: vi.fn(),
  reseal: vi.fn(),
}));

vi.mock("../../lib/query/rpc", () => ({
  rpc: {
    knotri: {
      tasks: {
        dispatch: calls.dispatch,
        approve: calls.approve,
        retry: calls.retry,
        cancel: calls.cancel,
      },
      receipts: { verify: calls.verify, export: calls.exportReceipt, reseal: calls.reseal },
    },
  },
}));

vi.mock("../../lib/locale/relative-time", () => ({ formatRelativeTime: () => "just now" }));

const TASK = "task-1";
const view = vi.hoisted(() => ({ current: null as KnotriTaskDetail | null }));
const handoffs = vi.hoisted(() => ({ current: [] as KnotriHandoff[] }));
const revisions = vi.hoisted(() => ({ current: [] as KnotriGraph[] }));
const history = vi.hoisted(() => ({
  current: {
    seals: [] as KnotriReceiptSealRecord[],
    coverage: {
      seal: 1,
      supersedes: null as string | null,
      children: [] as { taskId: string; receiptDigest: string }[],
      pending: [] as string[],
    },
    finishedSince: [] as string[],
  },
}));

let host: HTMLDivElement;
let queryClient: QueryClient;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  for (const call of Object.values(calls)) call.mockReset();
  handoffs.current = [];
  revisions.current = [];
  history.current = {
    seals: [],
    coverage: { seal: 1, supersedes: null, children: [], pending: [] },
    finishedSince: [],
  };
  queryClient = new QueryClient();
  host = document.createElement("div");
  root = createQueryRoot(host, queryClient);
});

afterEach(() => act(() => root.unmount()));

function dimension(dimension: "object" | "semblance" | "covenant") {
  return { dimension, ok: true, severity: "none" as const, reasons: [] };
}

const verdict = (overrides: Partial<KnotriVerdict> = {}): KnotriVerdict => ({
  id: "verdict-1",
  taskId: TASK,
  dispatchId: "dispatch-1",
  traceId: "trace-1",
  verdict: "harmonized",
  object: dimension("object"),
  semblance: dimension("semblance"),
  covenant: dimension("covenant"),
  confidence: null,
  repairs: [],
  dissonance: null,
  judgeModel: null,
  costMicros: 0,
  decidedAt: "2026-01-01T00:00:00.000Z",
  receiptId: null,
  ...overrides,
});

const detail = (
  state: KnotriTaskState,
  overrides: Partial<KnotriTaskDetail> = {},
): KnotriTaskDetail => ({
  id: TASK,
  spaceId: "space-1",
  botId: null,
  threadId: null,
  state,
  objective: "Read the pricing page",
  covenantId: "covenant-1",
  covenantVersion: 1,
  covenantDigest: "digest-1",
  parentTaskId: null,
  deadlineAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  graph: null,
  dispatches: [],
  verdicts: [],
  approvals: [],
  receipt: null,
  audit: [
    {
      seq: 1,
      at: "2026-01-01T00:00:00.000Z",
      from: "drafted",
      to: "planned",
      event: "plan_accepted",
      digest: "digest-audit-1",
      prevDigest: null,
    },
  ],
  ...overrides,
});

/** Renders with the task already in the cache, as a second visit to the page has it. */
async function show(
  task: KnotriTaskDetail,
  options: { onOpenTask?: (taskId: string) => void } = {},
) {
  view.current = task;
  queryClient.setQueryData(["knotri", "task", TASK], task);
  // The handoff list and the plan history resolve on their own; seed them so the first paint has them.
  queryClient.setQueryData(["knotri", "handoffs", TASK], { items: handoffs.current });
  queryClient.setQueryData(["knotri", "graph-history", TASK], {
    taskId: TASK,
    items: revisions.current,
  });
  queryClient.setQueryData(["knotri", "receipt-history", TASK], history.current);
  await act(() =>
    root.render(
      <I18nProvider i18n={i18n}>
        <TaskDetailView taskId={TASK} {...options} />
      </I18nProvider>,
    ),
  );
}

const PLAN_GRAPH = {
  id: "graph-1",
  taskId: TASK,
  revision: 1,
  digest: "graph-digest",
  source: "user" as const,
  body: {
    rootGoal: "Read the pricing page",
    rollbackPoint: "s1",
    steps: [
      { id: "s1", intent: "Open the list", action: "navigate", requires: [] },
      { id: "s2", intent: "Read the price", action: "extract", requires: ["s1"] },
    ],
  },
  createdAt: "2026-01-01T00:00:00.000Z",
};

const button = (label: string) =>
  [...host.querySelectorAll("button")].find((element) => element.textContent?.includes(label)) ??
  null;

it("offers Dispatch on a task that has not run, and nothing else", async () => {
  await show(detail("planned"));
  expect(button("Dispatch")).not.toBeNull();
  expect(button("Approve and run")).toBeNull();
  expect(button("Try again")).toBeNull();
});

it("dispatches the task the page is showing", async () => {
  calls.dispatch.mockResolvedValue({
    kind: "dispatched",
    dispatchId: "d",
    runId: "r",
    blockReasons: [],
    approvalIds: [],
  });
  await show(detail("planned"));
  await act(async () => button("Dispatch")?.click());
  expect(calls.dispatch).toHaveBeenCalledWith({ taskId: TASK });
});

it("asks for a person instead of dispatch when the task is waiting", async () => {
  await show(detail("awaiting_human"));
  expect(button("Approve and run")).not.toBeNull();
  expect(button("Dispatch")).toBeNull();
});

it("offers another run, not a dispatch, on a failed task", async () => {
  calls.retry.mockResolvedValue({
    kind: "dispatched",
    dispatchId: "d",
    runId: "r",
    blockReasons: [],
    approvalIds: [],
  });
  await show(detail("failed"));
  const retry = button("Try again");
  expect(retry).not.toBeNull();
  expect(button("Dispatch")).toBeNull();
  await act(async () => retry?.click());
  expect(calls.retry).toHaveBeenCalledWith({ taskId: TASK });
});

it("does not offer to cancel a task that is already finished", async () => {
  await show(detail("harmonized"));
  expect(button("Cancel")).toBeNull();
  expect(button("Try again")).toBeNull();
});

it("shows what failed, dimension by dimension, on a dissonant verdict", async () => {
  await show(
    detail("dissonant", {
      verdicts: [
        verdict({
          verdict: "dissonant",
          object: {
            ...dimension("object"),
            ok: false,
            severity: "fail",
            reasons: ["price_missing"],
          },
          dissonance: {
            blocking: true,
            summary: "The page never showed a price.",
            dimensions: { object: "fail", semblance: "none", covenant: "none" },
            reasons: ["price_missing"],
          },
        }),
      ],
    }),
  );
  expect(host.textContent).toContain("Dissonant");
  expect(host.textContent).toContain("price_missing");
  expect(host.textContent).toContain("The page never showed a price.");
});

it("verifies the receipt it is holding, by id", async () => {
  calls.verify.mockResolvedValue({
    valid: true,
    reasons: [],
    warnings: [],
    verifiedAt: "2026-01-01T00:00:00.000Z",
    keyId: "key-1",
    bodyDigest: "digest-abc",
    signed: true,
    coverage: { children: [], pending: [] },
  });
  await show(
    detail("harmonized", {
      receipt: {
        id: "receipt-1",
        taskId: TASK,
        version: 1,
        merkleRoot: "root-abc",
        digest: "digest-abc",
        signature: "sig",
        keyId: "key-1",
        issuedAt: "2026-01-01T00:00:00.000Z",
      },
    }),
  );
  expect(host.textContent).toContain("root-abc");
  expect(host.textContent).toContain("key-1");
  await act(async () => button("Verify")?.click());
  expect(calls.verify).toHaveBeenCalledWith({ receiptId: "receipt-1" });
});

it("shows what a receipt covers and the caveats the check found", async () => {
  calls.verify.mockResolvedValue({
    valid: true,
    reasons: [],
    // A delegate that finished after this receipt was sealed: still valid, still worth saying.
    warnings: ["child_receipt_missing:task-child"],
    verifiedAt: "2026-01-01T00:00:00.000Z",
    keyId: "key-1",
    bodyDigest: "digest-abc",
    signed: true,
    coverage: {
      children: [{ taskId: "task-child", receiptDigest: "digest-child" }],
      pending: [],
    },
  });
  await show(
    detail("harmonized", {
      receipt: {
        id: "receipt-1",
        taskId: TASK,
        version: 1,
        merkleRoot: "root-abc",
        digest: "digest-abc",
        signature: "sig",
        keyId: "key-1",
        issuedAt: "2026-01-01T00:00:00.000Z",
      },
    }),
  );
  await act(async () => button("Verify")?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  expect(host.textContent).toContain("Covers delegated receipts");
  expect(host.textContent).toContain("Still running");
  expect(host.textContent).toContain("child_receipt_missing:task-child");
});

it("numbers the seal, and offers a re-seal only once the task has settled", async () => {
  const receipt = {
    id: "receipt-2",
    taskId: TASK,
    version: 2,
    merkleRoot: "root-abc",
    digest: "digest-abc",
    signature: "sig",
    keyId: "key-1",
    issuedAt: "2026-01-01T00:00:00.000Z",
  };
  await show(detail("harmonized", { receipt }));
  expect(host.textContent).toContain("Seal 2");
  expect(host.textContent).toContain("(re-sealed)");
  expect(button("Seal again")).not.toBeNull();

  // A task still in flight has nothing to extend yet.
  await show(detail("executing", { receipt }));
  expect(button("Seal again")).toBeNull();
});

it("flags a delegate that landed after the seal, so nobody has to run Verify to find out", async () => {
  history.current = {
    seals: [
      {
        receiptId: "receipt-1",
        version: 1,
        seal: 1,
        digest: "digest-1",
        merkleRoot: "root-1",
        issuedAt: "2026-01-01T00:00:00.000Z",
        keyId: "key-1",
        supersedes: null,
        children: 0,
        pending: 1,
      },
    ],
    coverage: {
      seal: 1,
      supersedes: null,
      children: [],
      pending: ["task-child"],
    },
    finishedSince: ["task-child"],
  };
  await show(
    detail("harmonized", {
      receipt: {
        id: "receipt-1",
        taskId: TASK,
        version: 1,
        merkleRoot: "root-1",
        digest: "digest-1",
        signature: "sig",
        keyId: "key-1",
        issuedAt: "2026-01-01T00:00:00.000Z",
      },
    }),
  );

  expect(host.textContent).toContain("Delegated receipts landed after this seal");
  expect(host.textContent).toContain("Sealing again folds them in");
});

it("lists every seal, newest first, and says which one it replaced", async () => {
  history.current = {
    seals: [
      {
        receiptId: "receipt-2",
        version: 2,
        seal: 2,
        digest: "digest-2",
        merkleRoot: "root-2",
        issuedAt: "2026-01-02T00:00:00.000Z",
        keyId: "key-1",
        supersedes: "receipt-1",
        children: 1,
        pending: 0,
      },
      {
        receiptId: "receipt-1",
        version: 1,
        seal: 1,
        digest: "digest-1",
        merkleRoot: "root-1",
        issuedAt: "2026-01-01T00:00:00.000Z",
        keyId: "key-1",
        supersedes: null,
        children: 0,
        pending: 1,
      },
    ],
    coverage: {
      seal: 2,
      supersedes: "receipt-1",
      children: [{ taskId: "task-child", receiptDigest: "digest-child" }],
      pending: [],
    },
    finishedSince: [],
  };
  await show(
    detail("harmonized", {
      receipt: {
        id: "receipt-2",
        taskId: TASK,
        version: 2,
        merkleRoot: "root-2",
        digest: "digest-2",
        signature: "sig",
        keyId: "key-1",
        issuedAt: "2026-01-02T00:00:00.000Z",
      },
    }),
  );

  expect(host.textContent).toContain("Seals");
  // Both documents are listed: the old one was extended, not replaced.
  expect(host.textContent).toContain("covers 1");
  expect(host.textContent).toContain("covers 0");
  expect(host.textContent).toContain("replaces");
  expect(host.textContent).toContain("receipt-1");
  // The seal that named a delegate as in-flight still says so, even after the re-seal.
  expect(host.textContent).toContain("was waiting on");
  // Nothing left to fold in, so the card stops suggesting another seal.
  expect(host.textContent).not.toContain("Delegated receipts landed after this seal");
});

it("asks why a second seal is needed, and sends the reason", async () => {
  calls.reseal.mockResolvedValue({
    id: "receipt-2",
    taskId: TASK,
    version: 2,
    merkleRoot: "root-abc",
    digest: "digest-abc",
    signature: "sig",
    keyId: "key-1",
    issuedAt: "2026-01-01T00:00:00.000Z",
  });
  await show(
    detail("harmonized", {
      receipt: {
        id: "receipt-1",
        taskId: TASK,
        version: 1,
        merkleRoot: "root-abc",
        digest: "digest-abc",
        signature: "sig",
        keyId: "key-1",
        issuedAt: "2026-01-01T00:00:00.000Z",
      },
    }),
  );

  await act(async () => button("Seal again")?.click());
  const submit = () =>
    [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (element) => element.textContent?.trim() === "Seal again",
    ) ?? null;
  // Nothing leaves until the reason is a sentence.
  expect(submit()?.disabled).toBe(true);

  const area = document.body.querySelector<HTMLTextAreaElement>("#knotri-reseal-reason");
  if (!area) throw new Error("no reason field");
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(area, "委派那一段晚完成");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => submit()?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  expect(calls.reseal).toHaveBeenCalledWith({ taskId: TASK, reason: "委派那一段晚完成" });
});

it("says a receipt is still coming when there is none", async () => {
  await show(detail("executing"));
  expect(host.textContent).toContain("A receipt is issued once the task is verified.");
  expect(button("Verify")).toBeNull();
});

it("offers a hand-off only when there is a plan to cut from", async () => {
  await show(detail("planned"));
  expect(button("Hand off")).toBeNull();

  await show(detail("planned", { graph: PLAN_GRAPH }));
  await act(async () => button("Hand off")?.click());
  // A dialog is portalled out of the view, so its text is read from the document.
  expect(document.body.textContent).toContain("Hand off work");
  expect(document.body.textContent).toContain("Steps it takes over");
});

it("lists what this task handed off and opens the child", async () => {
  const onOpenTask = vi.fn();
  handoffs.current = [
    {
      id: "handoff-1",
      spaceId: "space-1",
      parentTaskId: TASK,
      childTaskId: "task-2",
      objective: "Only read the price",
      stepIds: ["s1", "s2"],
      envelopeDigest: "sha256:envelope",
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-01T01:00:00.000Z",
    },
  ];

  await show(detail("planned", { graph: PLAN_GRAPH }), { onOpenTask });

  expect(host.textContent).toContain("Only read the price");
  expect(host.textContent).toContain("s1, s2");
  const open = [...host.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === "Open",
  );
  await act(async () => open?.click());
  expect(onOpenTask).toHaveBeenCalledWith("task-2");
});

it("says which task this one was handed off from", async () => {
  await show(detail("planned", { parentTaskId: "task-parent" }));
  expect(host.textContent).toContain("handed off from");
  expect(host.textContent).toContain("task-parent");
});

it("says what the repair changed instead of only that it changed", async () => {
  await show(
    detail("repaired", {
      verdicts: [
        verdict({
          verdict: "repaired",
          repairs: [
            { kind: "annotate_step", stepId: "s2", note: "价格含税" },
            { kind: "mark_step_skipped", stepId: "s3", reason: "页面没有库存" },
            { kind: "insert_review_step", afterStepId: null, note: "先确认币种" },
          ],
        }),
      ],
    }),
  );

  expect(host.textContent).toContain("What the repair changed");
  expect(host.textContent).toContain("Note added to step s2: 价格含税");
  expect(host.textContent).toContain("Step s3 skipped: 页面没有库存");
  expect(host.textContent).toContain("before the first step: 先确认币种");
});

it("shows the plan history once the plan has more than one revision", async () => {
  revisions.current = [
    {
      id: "graph-1",
      taskId: TASK,
      revision: 1,
      digest: "digest-1",
      source: "planner",
      body: PLAN_GRAPH.body,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "graph-2",
      taskId: TASK,
      revision: 2,
      digest: "digest-2",
      source: "repair",
      body: PLAN_GRAPH.body,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  ];

  await show(detail("repaired", { graph: PLAN_GRAPH }));

  expect(host.textContent).toContain("Plan history");
  expect(host.textContent).toContain("v2");
});
