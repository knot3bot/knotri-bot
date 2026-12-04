import { Trans, useLingui } from "@lingui/react/macro";
import type { KnotriCovenantVersion, KnotriTaskSummary, KnotriTemplate } from "@rakazo/contracts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  OptionSelect,
  Spinner,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Download, Plus, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { KnotriAttestations } from "../../components/knotri/attestation-panel";
import { KnotriFleet } from "../../components/knotri/fleet-panel";
import { KnotriHandoffImport } from "../../components/knotri/handoff-import";
import { KnotriPeerNotices } from "../../components/knotri/peer-notices";
import { KnotriPolicy } from "../../components/knotri/policy-panel";
import { KnotriReputation } from "../../components/knotri/reputation-panel";
import { KnotriTaskDetail } from "../../components/knotri/task-detail";
import { KnotriStateBadge } from "../../components/knotri/verdict-badge";
import { KnotriWorkers } from "../../components/knotri/worker-policy";
import { formatRelativeTime } from "../../lib/locale/relative-time";
import { useSpaceQueries } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";

type Tab = "board" | "tasks" | "approvals" | "covenants" | "workers";

/** States in which a run is moving, so a view showing them has to keep asking. */
const RUNNING = ["dispatched", "executing", "verifying"];

const DEFAULT_COVENANT = {
  id: "pc-default",
  version: 1,
  forbidden: [
    {
      id: "no-pay",
      label: "Do not pay or place an order",
      actionKinds: ["pay", "purchase"],
      targets: [],
    },
    { id: "no-delete", label: "Do not delete data", actionKinds: ["delete"], targets: [] },
    {
      id: "no-send",
      label: "Do not send messages on my behalf",
      actionKinds: ["send"],
      targets: [],
    },
  ],
  approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
  valuePriority: ["correctness", "reversibility", "speed"],
};

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-border/60 p-3">
      <div className="text-caption text-muted-foreground">{label}</div>
      <div className="text-heading-md font-medium text-foreground">{value}</div>
      {hint ? <div className="text-caption text-muted-foreground">{hint}</div> : null}
    </div>
  );
}

function BoardTab() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const stats = useQuery(queries.knotri.stats.overview.queryOptions());
  const verdicts = useQuery(queries.knotri.verdicts.list.queryOptions({ input: { limit: 20 } }));

  if (stats.isPending) {
    return (
      <div className="flex h-32 items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const data = stats.data;
  const rate = data?.harmonyRate;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Metric
          label={t`Harmony rate`}
          value={rate === null || rate === undefined ? "—" : `${Math.round(rate * 100)}%`}
          hint={t`Verified vs failed`}
        />
        <Metric
          label={t`Tasks`}
          value={String(data?.tasks.total ?? 0)}
          hint={`${data?.tasks.inFlight ?? 0} ${t`in flight`}`}
        />
        <Metric
          label={t`Receipts`}
          value={String(data?.receipts.issued ?? 0)}
          hint={`${data?.receipts.signed ?? 0} ${t`signed`}`}
        />
        <Metric label={t`Waiting for you`} value={String(data?.approvals.pending ?? 0)} />
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-body-md">
              <Trans>Why tasks failed</Trans>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {data && data.topReasons.length > 0 ? (
              <ul className="space-y-1">
                {data.topReasons.map((reason) => (
                  <li
                    key={reason.reason}
                    className="flex items-center justify-between gap-2 text-body-sm"
                  >
                    <span className="truncate font-mono text-muted-foreground">
                      {reason.reason}
                    </span>
                    <Badge variant="secondary">{reason.count}</Badge>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-body-sm text-muted-foreground">
                <Trans>Nothing has failed yet.</Trans>
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-body-md">
              <Trans>Recent verdicts</Trans>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {verdicts.data && verdicts.data.items.length > 0 ? (
              <ul className="space-y-1">
                {verdicts.data.items.map((verdict) => (
                  <li key={verdict.id} className="flex items-center gap-2 text-caption">
                    <Badge
                      variant={
                        verdict.verdict === "harmonized"
                          ? "default"
                          : verdict.verdict === "dissonant"
                            ? "destructive"
                            : "secondary"
                      }
                    >
                      {verdict.verdict}
                    </Badge>
                    <span className="truncate font-mono text-muted-foreground">
                      {verdict.taskId}
                    </span>
                    <span className="ml-auto text-muted-foreground">
                      {formatRelativeTime(verdict.decidedAt)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-body-sm text-muted-foreground">
                <Trans>No verdict yet. Dispatch a task to see one here.</Trans>
              </p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function TasksTab({
  tasks,
  selectedId,
  onSelect,
}: {
  tasks: KnotriTaskSummary[];
  selectedId: string | null;
  onSelect: (taskId: string) => void;
}) {
  const { t } = useLingui();
  if (tasks.length === 0) {
    return (
      <p className="p-6 text-center text-body-sm text-muted-foreground">
        <Trans>No task yet. Create one and it will show up here.</Trans>
      </p>
    );
  }
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
      <ul className="space-y-1">
        {tasks.map((task) => (
          <li key={task.id}>
            <button
              type="button"
              onClick={() => onSelect(task.id)}
              className={`w-full rounded-lg border p-2 text-left transition-colors ${
                selectedId === task.id
                  ? "border-primary/40 bg-muted/60"
                  : "border-border/60 hover:bg-muted/40"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-body-sm text-foreground">{task.objective}</span>
                <KnotriStateBadge state={task.state} />
              </div>
              <div className="mt-1 flex items-center justify-between text-caption text-muted-foreground">
                <span className="font-mono">{task.id.slice(0, 18)}</span>
                <span>{formatRelativeTime(task.createdAt)}</span>
              </div>
            </button>
          </li>
        ))}
      </ul>
      <div className="min-w-0">
        {selectedId ? (
          // Keyed by task: a verification result belongs to the receipt it was run on, and a
          // recycled component would show the previous task's coverage on the new one.
          <KnotriTaskDetail key={selectedId} taskId={selectedId} onOpenTask={onSelect} />
        ) : (
          <p className="p-6 text-center text-body-sm text-muted-foreground">{t`Pick a task to see its plan, evidence and receipt.`}</p>
        )}
      </div>
    </div>
  );
}

function ApprovalsTab() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  // A person watching this tab is waiting for something to appear; ask again while they look.
  const approvals = useQuery({
    ...queries.knotri.approvals.list.queryOptions({ input: { state: "pending", limit: 50 } }),
    refetchInterval: 5000,
  });

  const decide = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: "allow" | "deny" }) =>
      rpc.knotri.approvals.decide({ id, decision }),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
    },
    onError: (error) => toast.error(errorText(error)),
  });

  if (approvals.isPending) {
    return (
      <div className="flex h-32 items-center justify-center">
        <Spinner />
      </div>
    );
  }
  const items = approvals.data?.items ?? [];
  if (items.length === 0) {
    return (
      <p className="p-6 text-center text-body-sm text-muted-foreground">
        <Trans>Nothing is waiting for you.</Trans>
      </p>
    );
  }

  return (
    <ul className="space-y-2">
      {items.map((approval) => (
        <li
          key={approval.id}
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 p-3"
        >
          <div className="min-w-0">
            <div className="text-body-sm text-foreground">
              <Trans>Step</Trans>:{" "}
              <span className="font-mono">{approval.actionKey ?? t`whole task`}</span>
            </div>
            <div className="flex items-center gap-2 text-caption text-muted-foreground">
              <span className="font-mono">{approval.taskId}</span>
              <span>{formatRelativeTime(approval.createdAt)}</span>
            </div>
          </div>
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() => decide.mutate({ id: approval.id, decision: "allow" })}
              disabled={decide.isPending}
            >
              <Trans>Allow once</Trans>
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => decide.mutate({ id: approval.id, decision: "deny" })}
              disabled={decide.isPending}
            >
              <Trans>Deny</Trans>
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function CovenantsTab({ items }: { items: KnotriCovenantVersion[] }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const active = items.find((item) => item.status === "active") ?? items[0];
  const [draft, setDraft] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      if (!active) throw new Error("no covenant");
      return rpc.knotri.covenants.save({
        scope: "personal",
        name: active.name,
        expectedVersion: active.version,
        body: JSON.parse(draft ?? JSON.stringify(active.body)),
      });
    },
    onSuccess: async () => {
      toast.success(t`Saved as a new version`);
      setDraft(null);
      await queryClient.invalidateQueries();
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const create = useMutation({
    mutationFn: () =>
      rpc.knotri.covenants.save({
        scope: "personal",
        name: "My covenant",
        expectedVersion: 0,
        body: DEFAULT_COVENANT,
      }),
    onSuccess: async () => {
      toast.success(t`Covenant created`);
      await queryClient.invalidateQueries();
    },
    onError: (error) => toast.error(errorText(error)),
  });

  if (!active) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-body-md">
            <Trans>Start with a covenant</Trans>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-body-sm text-muted-foreground">
            <Trans>
              Your covenant is the set of red lines every task is checked against. It ships with
              sensible defaults; edit it any time.
            </Trans>
          </p>
          <Button onClick={() => create.mutate()} disabled={create.isPending}>
            <Plus className="size-4" />
            <Trans>Create my covenant</Trans>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-body-md text-foreground">{active.name}</div>
          <div className="flex items-center gap-2 text-caption text-muted-foreground">
            <span>
              <Trans>Version</Trans> {active.version}
            </span>
            <span>{formatRelativeTime(active.createdAt)}</span>
          </div>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setDraft(JSON.stringify(active.body, null, 2))}
          >
            <Trans>Edit</Trans>
          </Button>
        </div>
      </div>

      {draft === null ? (
        <pre className="max-h-96 overflow-auto rounded-lg border border-border/60 bg-muted/30 p-3 text-caption">
          {JSON.stringify(active.body, null, 2)}
        </pre>
      ) : (
        <div className="space-y-2">
          <Textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            className="min-h-80 font-mono text-caption"
            spellCheck={false}
          />
          <div className="flex gap-2">
            <Button onClick={() => save.mutate()} disabled={save.isPending}>
              <Trans>Save as version</Trans> {active.version + 1}
            </Button>
            <Button variant="ghost" onClick={() => setDraft(null)}>
              <Trans>Cancel</Trans>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function CreateTaskDialog({
  open,
  onOpenChange,
  covenantId,
  templates,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  covenantId: string | null;
  templates: KnotriTemplate[];
  onCreated: (taskId: string) => void;
}) {
  const { t } = useLingui();
  const [objective, setObjective] = useState("");
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? "");
  const [target, setTarget] = useState("");
  // Running is the usual intent, so it stays checked; turning it off is how a plan gets reviewed
  // and edited before anything is sent to an executor.
  const [runNow, setRunNow] = useState(true);

  const submit = useMutation({
    mutationFn: async () => {
      const template = templates.find((item) => item.id === templateId) ?? templates[0];
      if (!covenantId || !template) throw new Error("missing covenant or template");
      const created = await rpc.knotri.tasks.submit({
        objective: objective.trim() || template.objective,
        personalCovenantId: covenantId,
        taskCovenant: {
          id: `cv-task-${crypto.randomUUID()}`,
          objective: objective.trim() || template.objective,
          successCriteria: template.successCriteria,
          forbiddenLabels: template.forbiddenLabels,
        },
        graph: {
          rootGoal: objective.trim() || template.objective,
          rollbackPoint: null,
          steps: template.suggestedSteps.map((step, index) => ({
            id: `s${index + 1}`,
            intent: step.intent,
            actionKind: step.actionKind,
            ...(target.trim() ? { target: target.trim() } : {}),
            dependsOn: index === 0 ? [] : [`s${index}`],
            optional: false,
          })),
        },
      });
      if (runNow) await rpc.knotri.tasks.dispatch({ taskId: created.taskId });
      return created;
    },
    onSuccess: (created) => {
      toast.success(t`Task created`);
      onOpenChange(false);
      setObjective("");
      onCreated(created.taskId);
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const options = templates.map((template) => ({ value: template.id, label: template.name }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans>New task</Trans>
          </DialogTitle>
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel>
              <Trans>What should it achieve?</Trans>
            </FieldLabel>
            <Input
              value={objective}
              onChange={(event) => setObjective(event.target.value)}
              placeholder={t`Collect this week's prices from the supplier page`}
            />
          </Field>
          <Field>
            <FieldLabel>
              <Trans>Template</Trans>
            </FieldLabel>
            <OptionSelect
              value={templateId}
              onValueChange={setTemplateId}
              options={options}
              placeholder={t`Pick a starting point`}
            />
          </Field>
          <Field>
            <FieldLabel>
              <Trans>Where (optional)</Trans>
            </FieldLabel>
            <Input
              value={target}
              onChange={(event) => setTarget(event.target.value)}
              placeholder="https://example.com/page"
            />
          </Field>
        </FieldGroup>
        <p className="text-caption text-muted-foreground">
          <Trans>
            Every step is checked against your covenant before it runs. A forbidden action is
            refused, not turned into an approval card.
          </Trans>
        </p>
        <div className="flex items-center gap-2">
          <Checkbox
            checked={runNow}
            aria-label={t`Run it now`}
            onCheckedChange={(checked) => setRunNow(checked === true)}
          />
          <span className="text-body-sm text-foreground">
            <Trans>Run it now</Trans>
          </span>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button onClick={() => submit.mutate()} disabled={submit.isPending || !covenantId}>
            <Trans>Create task</Trans>
            <ArrowRight className="size-4" />
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function KnotriPage() {
  const queries = useSpaceQueries();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>("board");
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const selectedId = params.get("task");

  const tasks = useQuery({
    ...queries.knotri.tasks.list.queryOptions({ input: { limit: 50 } }),
    // A list that holds a running task is a live view; a settled one can stay where it is. The
    // read also restarts supervision on the server, which is what keeps a restart from stranding it.
    refetchInterval: (query) => {
      const items = (query.state.data as { items: KnotriTaskSummary[] } | undefined)?.items;
      return items?.some((item) => RUNNING.includes(item.state)) ? 5000 : false;
    },
  });
  const covenants = useQuery(
    queries.knotri.covenants.list.queryOptions({ input: { scope: "personal" } }),
  );
  const templates = useQuery(queries.knotri.templates.list.queryOptions());

  const activeCovenant = useMemo(
    () => covenants.data?.items.find((item) => item.status === "active") ?? null,
    [covenants.data],
  );

  const select = (taskId: string | null) => {
    const next = new URLSearchParams(params);
    if (taskId) next.set("task", taskId);
    else next.delete("task");
    if (taskId) setTab("tasks");
    setParams(next, { replace: true });
  };

  const TAB_LABELS: Record<Tab, React.ReactNode> = {
    board: <Trans>Harmony</Trans>,
    tasks: <Trans>Tasks</Trans>,
    approvals: <Trans>Approvals</Trans>,
    covenants: <Trans>Covenant</Trans>,
    workers: <Trans>Workers</Trans>,
  };

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 p-4 lg:p-6">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-heading-sm font-medium text-foreground">
            <Trans>Task verification</Trans>
          </h1>
          <p className="text-body-sm text-muted-foreground">
            <Trans>
              Every task carries its plan, its evidence and a signed receipt you can verify offline.
            </Trans>
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => void tasks.refetch()}>
            <RefreshCw className="size-4" />
            <Trans>Refresh</Trans>
          </Button>
          <Button variant="outline" size="sm" onClick={() => setImporting(true)}>
            <Download className="size-4" />
            <Trans>Accept handoff</Trans>
          </Button>
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus className="size-4" />
            <Trans>New task</Trans>
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap gap-1 rounded-lg bg-muted/40 p-1">
        {(Object.keys(TAB_LABELS) as Tab[]).map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => setTab(item)}
            className={`rounded-md px-3 py-1.5 text-body-sm transition-colors ${
              tab === item
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {TAB_LABELS[item]}
          </button>
        ))}
      </div>

      {tab === "board" ? <BoardTab /> : null}
      {tab === "tasks" ? (
        <TasksTab
          tasks={tasks.data?.items ?? []}
          selectedId={selectedId}
          onSelect={(taskId) => select(taskId)}
        />
      ) : null}
      {tab === "approvals" ? <ApprovalsTab /> : null}
      {tab === "covenants" ? (
        <div className="space-y-4">
          <KnotriPolicy />
          <CovenantsTab items={covenants.data?.items ?? []} />
        </div>
      ) : null}
      {tab === "workers" ? (
        <div className="space-y-4">
          <KnotriWorkers />
          <KnotriReputation />
          <KnotriAttestations />
          <KnotriFleet />
          <KnotriPeerNotices />
        </div>
      ) : null}

      <CreateTaskDialog
        open={creating}
        onOpenChange={setCreating}
        covenantId={activeCovenant?.id ?? null}
        templates={templates.data?.items ?? []}
        onCreated={(taskId) => {
          setTab("tasks");
          select(taskId);
          void tasks.refetch();
        }}
      />

      <KnotriHandoffImport
        open={importing}
        onOpenChange={setImporting}
        onAccepted={(taskId) => {
          setTab("tasks");
          select(taskId);
          void tasks.refetch();
        }}
      />
    </div>
  );
}
