import { Trans, useLingui } from "@lingui/react/macro";
import type { KnotriPolicyImpact, KnotriPolicyPack, KnotriRiskClass } from "@rakazo/contracts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  Spinner,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Scale, Trash2 } from "lucide-react";
import { useState } from "react";
import { formatRelativeTime } from "../../lib/locale/relative-time";
import { useSpaceQueries } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";

/**
 * The Space's policy pack: the floor every task started here inherits.
 *
 * A person's covenant says what they are willing to let an agent do. This says what the team does
 * not do at all, and the difference is that a person cannot choose it away: the submit path reads
 * this row, not the request. So the panel is deliberately a publisher, not a settings form. Every
 * save is a new version that says why, and the versions never disappear.
 */

const RISK_LEVELS: KnotriRiskClass[] = ["low", "medium", "high"];

/** Rules are entered as one line; the wire wants a list. */
function actionKinds(text: string): string[] {
  return text
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function shortDigest(digest: string): string {
  return digest.replace(/^sha256:/, "").slice(0, 12);
}

function RuleLine({ rule }: { rule: KnotriPolicyPack["forbidden"][number] }) {
  return (
    <li className="flex flex-wrap items-baseline gap-2 border-b border-border/60 py-1.5 last:border-0">
      <span>{rule.label}</span>
      {rule.actionKinds.length > 0 ? (
        <span className="font-mono text-caption text-muted-foreground">
          {rule.actionKinds.join(", ")}
        </span>
      ) : null}
    </li>
  );
}

function PackSummary({ pack }: { pack: KnotriPolicyPack }) {
  const { t } = useLingui();
  const publishedAt = formatRelativeTime(pack.publishedAt);
  const publishedBy = pack.publishedBy ?? t`someone`;
  const inherited = pack.sources.some((source) => source.scope === "organization");
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
        <Badge variant="secondary">{t`in force`}</Badge>
        {inherited ? (
          <Badge variant="outline">
            <Trans>organization included</Trans>
          </Badge>
        ) : null}
        <span>
          <Trans>Version {pack.version}</Trans>
        </span>
        <span className="font-mono">{shortDigest(pack.digest)}</span>
        <span>
          <Trans>
            Published {publishedAt} by {publishedBy}
          </Trans>
        </span>
      </div>
      {pack.forbidden.length > 0 ? (
        <ul className="text-body-sm">
          {pack.forbidden.map((rule) => (
            <RuleLine key={rule.id} rule={rule} />
          ))}
        </ul>
      ) : (
        <p className="text-caption text-muted-foreground">
          <Trans>No rules yet.</Trans>
        </p>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted-foreground">
        <span>
          {pack.approval.autoApprove ? (
            <Trans>Steps run without asking</Trans>
          ) : (
            <Trans>A person approves before a step runs</Trans>
          )}
        </span>
        <span>
          <Trans>Risk ceiling {pack.approval.riskClass}</Trans>
        </span>
        <span>
          {pack.requireEvidence ? (
            <Trans>A checkable criterion is required</Trans>
          ) : (
            <Trans>Any criterion is accepted</Trans>
          )}
        </span>
      </div>
      {pack.note ? <p className="text-caption text-muted-foreground">{pack.note}</p> : null}
    </div>
  );
}

type RuleDraft = { id?: string; label: string; kinds: string };

function PublishDialog({
  pack,
  organization,
  open,
  onOpenChange,
}: {
  pack: KnotriPolicyPack | null;
  organization: KnotriPolicyPack | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [rules, setRules] = useState<RuleDraft[]>(
    pack?.forbidden.map((rule) => ({
      id: rule.id,
      label: rule.label,
      kinds: rule.actionKinds.join(", "),
    })) ?? [],
  );
  const [autoApprove, setAutoApprove] = useState(pack?.approval.autoApprove ?? false);
  const [riskClass, setRiskClass] = useState<KnotriRiskClass>(pack?.approval.riskClass ?? "medium");
  const [requireEvidence, setRequireEvidence] = useState(pack?.requireEvidence ?? false);
  const [autoReseal, setAutoReseal] = useState(pack?.autoReseal ?? false);
  const [scope, setScope] = useState<"space" | "organization">("space");
  const [impact, setImpact] = useState<KnotriPolicyImpact | null>(null);
  const [note, setNote] = useState("");

  const draft = () => ({
    scope,
    forbidden: rules
      .filter((rule) => rule.label.trim().length > 0)
      .map((rule) => ({
        ...(rule.id ? { id: rule.id } : {}),
        label: rule.label.trim(),
        actionKinds: actionKinds(rule.kinds),
      })),
    approval: {
      autoApprove,
      riskClass,
      // Carried over rather than edited here: this dialog is about the rules, and a field it
      // does not show must not be quietly reset.
      riskTriggers: pack?.approval.riskTriggers ?? [],
    },
    requireEvidence,
    autoReseal,
    valuePriority: pack?.valuePriority ?? [],
    note,
  });

  const publish = useMutation({
    mutationFn: () => rpc.knotri.policies.publish(draft()),
    onSuccess: async () => {
      toast.success(t`The next task will run under this version`);
      setNote("");
      setImpact(null);
      onOpenChange(false);
      await queryClient.invalidateQueries();
    },
    onError: (error) => toast.error(errorText(error)),
  });

  // A preview is answered by the server against the draft, so what the dialog shows is what the
  // gate would actually do, not a second opinion computed in the browser.
  const preview = useMutation({
    mutationFn: () => rpc.knotri.policies.impact({ draft: draft() }),
    onSuccess: (result) => setImpact(result),
    onError: (error) => toast.error(errorText(error)),
  });

  const patch = (index: number, next: Partial<RuleDraft>) =>
    setRules((current) => current.map((rule, at) => (at === index ? { ...rule, ...next } : rule)));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans>Publish a policy version</Trans>
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-caption text-muted-foreground">
            <Trans>
              Tasks started after this go under these rules, and nobody can narrow them away by
              choosing a looser covenant. Tasks already running keep the version they started with.
            </Trans>
          </p>

          <div className="space-y-2">
            <span className="text-body-sm">
              <Trans>Who this floor applies to</Trans>
            </span>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant={scope === "space" ? "secondary" : "ghost"}
                onClick={() => setScope("space")}
              >
                <Trans>This Space</Trans>
              </Button>
              <Button
                size="sm"
                variant={scope === "organization" ? "secondary" : "ghost"}
                onClick={() => setScope("organization")}
              >
                <Trans>Every Space in the organization</Trans>
              </Button>
            </div>
            <p className="text-caption text-muted-foreground">
              {scope === "organization" ? (
                <Trans>
                  An organization floor holds everywhere it owns. A Space may add rules on top, and
                  may never remove one.
                </Trans>
              ) : organization ? (
                <Trans>
                  A Space floor narrows the organization's for this Space only. The organization's
                  version {organization.version} still applies.
                </Trans>
              ) : (
                <Trans>A Space floor narrows the organization's for this Space only.</Trans>
              )}
            </p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-body-sm">
                <Trans>Rules</Trans>
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setRules((current) => [...current, { label: "", kinds: "" }])}
              >
                <Plus className="size-4" />
                <Trans>Add a rule</Trans>
              </Button>
            </div>
            {rules.length === 0 ? (
              <p className="text-caption text-muted-foreground">
                <Trans>
                  A version with no rules lowers the floor. That is allowed, and it is noted.
                </Trans>
              </p>
            ) : null}
            {rules.map((rule, index) => (
              <div key={`${rule.id ?? "new"}-${index}`} className="flex items-end gap-2">
                <Field className="flex-1">
                  <FieldLabel htmlFor={`knotri-policy-rule-${index}`}>
                    <Trans>Rule</Trans>
                  </FieldLabel>
                  <Input
                    id={`knotri-policy-rule-${index}`}
                    value={rule.label}
                    onChange={(event) => patch(index, { label: event.target.value })}
                    placeholder={t`Never pay a refund`}
                  />
                </Field>
                <Field className="w-40">
                  <FieldLabel htmlFor={`knotri-policy-kinds-${index}`}>
                    <Trans>Actions</Trans>
                  </FieldLabel>
                  <Input
                    id={`knotri-policy-kinds-${index}`}
                    value={rule.kinds}
                    onChange={(event) => patch(index, { kinds: event.target.value })}
                    placeholder="refund"
                  />
                </Field>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={t`Remove this rule`}
                  onClick={() => setRules((current) => current.filter((_, at) => at !== index))}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ))}
          </div>

          <FieldGroup>
            <Field>
              <FieldLabel>
                <Trans>Approval</Trans>
              </FieldLabel>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant={autoApprove ? "ghost" : "secondary"}
                  onClick={() => setAutoApprove(false)}
                >
                  <Trans>Ask first</Trans>
                </Button>
                <Button
                  size="sm"
                  variant={autoApprove ? "secondary" : "ghost"}
                  onClick={() => setAutoApprove(true)}
                >
                  <Trans>Automatic</Trans>
                </Button>
              </div>
            </Field>
            <Field>
              <FieldLabel>
                <Trans>Risk ceiling</Trans>
              </FieldLabel>
              <div className="flex gap-2">
                {RISK_LEVELS.map((level) => (
                  <Button
                    key={level}
                    size="sm"
                    variant={riskClass === level ? "secondary" : "ghost"}
                    onClick={() => setRiskClass(level)}
                  >
                    {level}
                  </Button>
                ))}
              </div>
            </Field>
            <Field>
              <FieldLabel>
                <Trans>Evidence</Trans>
              </FieldLabel>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant={requireEvidence ? "ghost" : "secondary"}
                  onClick={() => setRequireEvidence(false)}
                >
                  <Trans>Any criterion</Trans>
                </Button>
                <Button
                  size="sm"
                  variant={requireEvidence ? "secondary" : "ghost"}
                  onClick={() => setRequireEvidence(true)}
                >
                  <Trans>Must be checkable</Trans>
                </Button>
              </div>
            </Field>
            <Field>
              <FieldLabel>
                <Trans>Late delegates</Trans>
              </FieldLabel>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant={autoReseal ? "ghost" : "secondary"}
                  onClick={() => setAutoReseal(false)}
                >
                  <Trans>Seal once</Trans>
                </Button>
                <Button
                  size="sm"
                  variant={autoReseal ? "secondary" : "ghost"}
                  onClick={() => setAutoReseal(true)}
                >
                  <Trans>Seal again when a delegate lands</Trans>
                </Button>
              </div>
            </Field>
            <Field>
              <FieldLabel htmlFor="knotri-policy-note">
                <Trans>Why this version</Trans>
              </FieldLabel>
              <Textarea
                id="knotri-policy-note"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                rows={2}
                placeholder={t`What changed and what it is for.`}
              />
            </Field>
          </FieldGroup>

          <div className="space-y-2 rounded-md border border-border/60 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body-sm">
                <Trans>Tasks already running</Trans>
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => preview.mutate()}
                disabled={preview.isPending}
              >
                <Trans>Check impact</Trans>
              </Button>
            </div>
            {impact ? (
              impact.counts.affected === 0 ? (
                <p className="text-caption text-muted-foreground">
                  <Trans>None of the {impact.counts.running} running tasks would be stopped.</Trans>
                </p>
              ) : (
                <div className="space-y-1">
                  <p className="text-caption text-destructive">
                    <Trans>
                      {impact.counts.affected} of {impact.counts.running} running tasks would be
                      stopped at {impact.counts.steps} steps.
                    </Trans>
                  </p>
                  <ul className="space-y-1 text-caption text-muted-foreground">
                    {impact.tasks.slice(0, 5).map((task) => (
                      <li key={task.taskId}>
                        {task.objective}
                        {task.steps.length > 0 ? (
                          <span className="font-mono"> ({task.steps.join(", ")})</span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              )
            ) : (
              <p className="text-caption text-muted-foreground">
                <Trans>
                  A preview runs against this draft, before anything is published. Tasks keep the
                  version they started with.
                </Trans>
              </p>
            )}
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button
              onClick={() => publish.mutate()}
              disabled={note.trim().length < 4 || publish.isPending}
            >
              <Scale className="size-4" />
              <Trans>Publish</Trans>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function KnotriPolicy() {
  const queryClient = useQueryClient();
  const queries = useSpaceQueries();
  const [publishing, setPublishing] = useState(false);

  const pack = useQuery(queries.knotri.policies.get.queryOptions());
  const history = useQuery(queries.knotri.policies.history.queryOptions());
  const current = pack.data?.pack ?? null;
  const organization = pack.data?.organization ?? null;
  const canPublish = pack.data?.canPublish ?? false;
  const versions = history.data?.space?.items ?? [];

  // The dialog seeds itself from the pack in force, so it may only open once that read has landed.
  const open = () => {
    void queryClient
      .ensureQueryData(queries.knotri.policies.get.queryOptions())
      .finally(() => setPublishing(true));
  };

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle>
          <Trans>Policy</Trans>
        </CardTitle>
        <Button size="sm" onClick={open} disabled={!canPublish}>
          <Trans>Publish a version</Trans>
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {pack.isLoading ? (
          <Spinner />
        ) : current ? (
          <PackSummary pack={current} />
        ) : organization ? (
          <div className="space-y-2">
            <PackSummary pack={organization} />
            <p className="text-caption text-muted-foreground">
              <Trans>Inherited from the organization. No version for this Space yet.</Trans>
            </p>
          </div>
        ) : (
          <p className="text-body-sm text-muted-foreground">
            <Trans>No policy yet. Every task starts from the person's own covenant.</Trans>
          </p>
        )}
        {versions.length > 1 ? (
          <div className="space-y-1">
            <span className="text-caption text-muted-foreground">
              <Trans>Earlier versions</Trans>
            </span>
            <ul className="text-caption text-muted-foreground">
              {versions
                .filter((version) => version.id !== current?.id)
                .map((version) => (
                  <li key={version.id} className="flex flex-wrap gap-2 border-b py-1 last:border-0">
                    <span>
                      <Trans>Version {version.version}</Trans>
                    </span>
                    {version.note ? <span>{version.note}</span> : null}
                    <span className="font-mono">{shortDigest(version.digest)}</span>
                  </li>
                ))}
            </ul>
          </div>
        ) : null}
      </CardContent>
      {publishing ? (
        <PublishDialog
          pack={current}
          organization={organization}
          open={publishing}
          onOpenChange={setPublishing}
        />
      ) : null}
    </Card>
  );
}
