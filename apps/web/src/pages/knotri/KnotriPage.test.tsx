// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { KnotriCovenantVersion, KnotriStats, KnotriTaskSummary } from "@rakazo/contracts";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { KnotriPage } from "./KnotriPage";

/**
 * The workbench as a person meets it: four tabs over one Space, a task list that opens a detail,
 * and the two doors into the page - a new task and an envelope from another deployment.
 *
 * The detail view and the import dialog are stood in for: what is under test here is the page's own
 * wiring - which data each tab asks for, and where a click sends the reader.
 */
const data = vi.hoisted(() => ({
  tasks: [] as KnotriTaskSummary[],
}));

vi.mock("../../components/knotri/task-detail", () => ({
  KnotriTaskDetail: ({ taskId }: { taskId: string }) => <div>detail:{taskId}</div>,
}));

vi.mock("../../components/knotri/handoff-import", () => ({
  KnotriHandoffImport: ({ open }: { open: boolean }) => (open ? <div>import-open</div> : null),
}));

const STATS: KnotriStats = {
  tasks: { total: 3, harmonized: 2, dissonant: 1, repaired: 0, inFlight: 0 },
  verdicts: { total: 3, harmonized: 2, dissonant: 1, repaired: 0 },
  receipts: { issued: 2, signed: 2 },
  approvals: { pending: 0 },
  topReasons: [{ reason: "text_missing", count: 1 }],
  harmonyRate: 2 / 3,
};

const TASK: KnotriTaskSummary = {
  id: "task-1",
  spaceId: "space-1",
  botId: null,
  threadId: null,
  state: "planned",
  objective: "对比三款耳机的价格",
  covenantId: "cv-1",
  covenantVersion: 1,
  covenantDigest: "sha256:covenant",
  parentTaskId: null,
  deadlineAt: null,
  createdAt: "2026-12-03T09:00:00.000Z",
  updatedAt: "2026-12-03T09:00:00.000Z",
};

const COVENANT: KnotriCovenantVersion = {
  id: "cv-1",
  spaceId: "space-1",
  scope: "personal",
  ownerUserId: null,
  botId: null,
  name: "我的义核",
  version: 1,
  digest: "sha256:covenant",
  status: "active",
  supersedesId: null,
  body: { id: "pc-1", version: 1, forbidden: [], approval: {} },
  createdBy: "user-1",
  createdAt: "2026-12-03T09:00:00.000Z",
};

vi.mock("../../lib/query/query", () => ({
  useSpaceQueries: () => ({
    knotri: {
      stats: {
        overview: {
          queryOptions: () => ({ queryKey: ["knotri", "stats"], queryFn: async () => STATS }),
        },
      },
      verdicts: {
        list: {
          queryOptions: () => ({
            queryKey: ["knotri", "verdicts"],
            queryFn: async () => ({ items: [] }),
          }),
        },
      },
      tasks: {
        list: {
          queryOptions: () => ({
            queryKey: ["knotri", "tasks"],
            queryFn: async () => ({ items: data.tasks }),
          }),
        },
      },
      covenants: {
        list: {
          queryOptions: () => ({
            queryKey: ["knotri", "covenants"],
            queryFn: async () => ({ items: [COVENANT] }),
          }),
        },
      },
      policies: {
        get: {
          queryOptions: () => ({
            queryKey: ["knotri", "policy"],
            queryFn: async () => ({
              pack: null,
              organization: null,
              effective: null,
              canPublish: true,
            }),
          }),
        },
        history: {
          queryOptions: () => ({
            queryKey: ["knotri", "policy-history"],
            queryFn: async () => ({
              space: { current: null, items: [] },
              organization: { current: null, items: [] },
            }),
          }),
        },
      },
      templates: {
        list: {
          queryOptions: () => ({
            queryKey: ["knotri", "templates"],
            queryFn: async () => ({
              items: [
                {
                  id: "tpl-1",
                  name: "比价",
                  description: "对比公开价格",
                  objective: "对比价格",
                  forbiddenLabels: [],
                  successCriteria: [{ kind: "text_present", value: "¥999" }],
                  suggestedSteps: [{ intent: "打开列表页", actionKind: "navigate" }],
                },
              ],
            }),
          }),
        },
      },
      approvals: {
        list: {
          queryOptions: () => ({
            queryKey: ["knotri", "approvals"],
            queryFn: async () => ({ items: [] }),
          }),
        },
      },
    },
  }),
}));

const calls = vi.hoisted(() => ({ submit: vi.fn(), dispatch: vi.fn(), decide: vi.fn() }));

vi.mock("../../lib/query/rpc", () => ({
  rpc: {
    knotri: {
      tasks: { submit: calls.submit, dispatch: calls.dispatch },
      approvals: { decide: calls.decide },
      covenants: { save: calls.decide },
    },
  },
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  data.tasks = [TASK];
  calls.submit.mockReset();
  calls.dispatch.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createQueryRoot(host, new QueryClient({ defaultOptions: { queries: { retry: false } } }));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const button = (label: string) =>
  [...document.body.querySelectorAll("button")].find((element) =>
    element.textContent?.trim().includes(label),
  ) ?? null;

async function show() {
  await act(() =>
    root.render(
      <I18nProvider i18n={i18n}>
        <MemoryRouter>
          <KnotriPage />
        </MemoryRouter>
      </I18nProvider>,
    ),
  );
  // The tabs ask for their numbers on mount; one more turn lets those queries settle.
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
}

it("opens on the harmony board with the numbers a person checks first", async () => {
  await show();

  const text = document.body.textContent ?? "";
  expect(text).toContain("Harmony rate");
  expect(text).toContain("67%");
  expect(text).toContain("text_missing");
});

it("shows the task list and opens a task in the detail view", async () => {
  await show();
  await act(async () => button("Tasks")?.click());

  expect(document.body.textContent).toContain("对比三款耳机的价格");
  await act(async () => button("对比三款耳机的价格")?.click());

  expect(document.body.textContent).toContain("detail:task-1");
});

it("creates a task and runs it in one go, because running is the default", async () => {
  calls.submit.mockResolvedValue({ taskId: "task-2", state: "planned" });
  calls.dispatch.mockResolvedValue({ taskId: "task-2", dispatchId: "dispatch-1" });
  await show();

  await act(async () => button("New task")?.click());
  const input = document.body.querySelector<HTMLInputElement>("input");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    if (!input) throw new Error("no objective field");
    setter?.call(input, "抓一下本周价格");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Create task")?.click());

  expect(calls.submit).toHaveBeenCalledWith(
    expect.objectContaining({ objective: "抓一下本周价格", personalCovenantId: "cv-1" }),
  );
  expect(calls.dispatch).toHaveBeenCalledWith({ taskId: "task-2" });
});

it("keeps the run for later when the person unticks it", async () => {
  calls.submit.mockResolvedValue({ taskId: "task-2", state: "planned" });
  await show();

  await act(async () => button("New task")?.click());
  const runNow = document.body.querySelector<HTMLElement>('[aria-label="Run it now"]');
  await act(async () => runNow?.click());
  await act(async () => button("Create task")?.click());

  expect(calls.submit).toHaveBeenCalled();
  expect(calls.dispatch).not.toHaveBeenCalled();
});

it("opens the door for an envelope from another deployment", async () => {
  await show();

  await act(async () => button("Accept handoff")?.click());

  expect(document.body.textContent).toContain("import-open");
});
