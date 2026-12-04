-- KNOTRI's durable tables: covenants, tasks, plans, dispatches, evidence, verdicts, receipts,
-- approvals, the audit chain, worker scores and templates.
--
-- Pure addition, so the previous release keeps running unchanged. No foreign keys point at
-- Rakazo's own tables: Space, Bot, Thread and Run rows follow Rakazo's lifecycle, while a receipt
-- has to outlive them. Space deletion clears these rows in the same transaction as the Space, and
-- the server-side store always filters on "spaceId".
--
-- Postgres treats NULLs as distinct in a unique index, so the cases that matter for correctness
-- (one active personal covenant per user; built-in templates with no Space) use partial unique
-- indexes below rather than composite constraints.

-- CreateTable
CREATE TABLE "knotri_covenants" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "ownerUserId" TEXT,
    "botId" TEXT,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "body" JSONB NOT NULL,
    "digest" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "supersedesId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knotri_covenants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knotri_tasks" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "botId" TEXT,
    "threadId" TEXT,
    "userId" TEXT,
    "objective" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "covenantId" TEXT NOT NULL,
    "covenantVersion" INTEGER NOT NULL,
    "covenantDigest" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "rakazoTaskId" TEXT,
    "parentTaskId" TEXT,
    "handoffEnvelopeDigest" TEXT,
    "deadlineAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "knotri_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knotri_graphs" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "body" JSONB NOT NULL,
    "digest" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knotri_graphs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knotri_dispatches" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "workerNodeId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "rakazoRunId" TEXT,
    "subgraph" JSONB NOT NULL,
    "requestDigest" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "ttlMs" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "error" TEXT,

    CONSTRAINT "knotri_dispatches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knotri_evidence" (
    "id" TEXT NOT NULL,
    "dispatchId" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "fidelity" TEXT NOT NULL,
    "body" JSONB NOT NULL,
    "artifactRefs" TEXT[],
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knotri_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knotri_verdicts" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "dispatchId" TEXT NOT NULL,
    "traceId" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "object" JSONB NOT NULL,
    "semblance" JSONB NOT NULL,
    "covenant" JSONB NOT NULL,
    "confidence" DOUBLE PRECISION,
    "disposition" TEXT NOT NULL,
    "repairs" JSONB NOT NULL,
    "dissonance" JSONB,
    "judgeModel" TEXT,
    "costMicros" INTEGER NOT NULL DEFAULT 0,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "receiptId" TEXT,

    CONSTRAINT "knotri_verdicts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knotri_receipts" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "merkleRoot" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "signature" TEXT,
    "keyId" TEXT,
    "body" JSONB NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knotri_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knotri_approvals" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "dispatchId" TEXT,
    "kind" TEXT NOT NULL,
    "effectId" TEXT,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "decision" TEXT,
    "comment" TEXT,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "patchDigest" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knotri_approvals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knotri_audit" (
    "taskId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "prevDigest" TEXT,
    "digest" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "knotri_audit_pkey" PRIMARY KEY ("taskId","seq")
);

-- CreateTable
CREATE TABLE "knotri_worker_scores" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "workerNodeId" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowEnd" TIMESTAMP(3) NOT NULL,
    "dispatched" INTEGER NOT NULL DEFAULT 0,
    "harmonized" INTEGER NOT NULL DEFAULT 0,
    "repaired" INTEGER NOT NULL DEFAULT 0,
    "dissonant" INTEGER NOT NULL DEFAULT 0,
    "unauthorized" INTEGER NOT NULL DEFAULT 0,
    "p50LatencyMs" INTEGER,
    "costMicros" BIGINT NOT NULL DEFAULT 0,
    "score" DOUBLE PRECISION NOT NULL DEFAULT 0,

    CONSTRAINT "knotri_worker_scores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knotri_templates" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "body" JSONB NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knotri_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "knotri_covenants_spaceId_status_idx" ON "knotri_covenants"("spaceId", "status");

-- CreateIndex
CREATE INDEX "knotri_covenants_spaceId_digest_idx" ON "knotri_covenants"("spaceId", "digest");

-- CreateIndex
CREATE UNIQUE INDEX "knotri_covenants_spaceId_scope_ownerUserId_botId_name_versi_key" ON "knotri_covenants"("spaceId", "scope", "ownerUserId", "botId", "name", "version");

-- CreateIndex
CREATE UNIQUE INDEX "knotri_tasks_rakazoTaskId_key" ON "knotri_tasks"("rakazoTaskId");

-- CreateIndex
CREATE INDEX "knotri_tasks_spaceId_state_createdAt_idx" ON "knotri_tasks"("spaceId", "state", "createdAt");

-- CreateIndex
CREATE INDEX "knotri_tasks_spaceId_threadId_idx" ON "knotri_tasks"("spaceId", "threadId");

-- CreateIndex
CREATE UNIQUE INDEX "knotri_graphs_taskId_revision_key" ON "knotri_graphs"("taskId", "revision");

-- CreateIndex
CREATE INDEX "knotri_dispatches_taskId_startedAt_idx" ON "knotri_dispatches"("taskId", "startedAt");

-- CreateIndex
CREATE INDEX "knotri_dispatches_rakazoRunId_idx" ON "knotri_dispatches"("rakazoRunId");

-- CreateIndex
CREATE UNIQUE INDEX "knotri_evidence_dispatchId_digest_key" ON "knotri_evidence"("dispatchId", "digest");

-- CreateIndex
CREATE INDEX "knotri_verdicts_taskId_decidedAt_idx" ON "knotri_verdicts"("taskId", "decidedAt");

-- CreateIndex
CREATE INDEX "knotri_verdicts_verdict_decidedAt_idx" ON "knotri_verdicts"("verdict", "decidedAt");

-- CreateIndex
CREATE UNIQUE INDEX "knotri_receipts_digest_key" ON "knotri_receipts"("digest");

-- CreateIndex
CREATE UNIQUE INDEX "knotri_receipts_taskId_version_key" ON "knotri_receipts"("taskId", "version");

-- CreateIndex
CREATE INDEX "knotri_approvals_taskId_decidedAt_idx" ON "knotri_approvals"("taskId", "decidedAt");

-- CreateIndex
CREATE INDEX "knotri_approvals_state_kind_idx" ON "knotri_approvals"("state", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "knotri_worker_scores_spaceId_workerNodeId_windowStart_key" ON "knotri_worker_scores"("spaceId", "workerNodeId", "windowStart");

-- CreateIndex
CREATE INDEX "knotri_templates_spaceId_kind_idx" ON "knotri_templates"("spaceId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "knotri_templates_spaceId_name_version_key" ON "knotri_templates"("spaceId", "name", "version");

-- AddForeignKey
ALTER TABLE "knotri_graphs" ADD CONSTRAINT "knotri_graphs_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "knotri_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knotri_dispatches" ADD CONSTRAINT "knotri_dispatches_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "knotri_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knotri_evidence" ADD CONSTRAINT "knotri_evidence_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "knotri_dispatches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knotri_verdicts" ADD CONSTRAINT "knotri_verdicts_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "knotri_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knotri_receipts" ADD CONSTRAINT "knotri_receipts_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "knotri_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knotri_approvals" ADD CONSTRAINT "knotri_approvals_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "knotri_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knotri_approvals" ADD CONSTRAINT "knotri_approvals_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "knotri_dispatches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knotri_audit" ADD CONSTRAINT "knotri_audit_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "knotri_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One active personal covenant per user per Space. Version history is kept, only `active` is unique.
CREATE UNIQUE INDEX "knotri_covenants_active_personal"
  ON "knotri_covenants" ("spaceId", "ownerUserId")
  WHERE scope = 'personal' AND status = 'active' AND "ownerUserId" IS NOT NULL;

-- Built-in templates belong to no Space, so their name/version pair is still unique.
CREATE UNIQUE INDEX "knotri_templates_builtin_name_version"
  ON "knotri_templates" ("name", "version")
  WHERE "spaceId" IS NULL;

-- Row-level security, in the shape of 20261022120000_row_level_security_tenant_tables: a tenant
-- policy for the Space the connection set, and a system policy for the explicit cross-Space
-- bypass. Tables without a "spaceId" column inherit the boundary through their task row.
DO $$
DECLARE
  protected text;
BEGIN
  FOREACH protected IN ARRAY ARRAY[
    'knotri_covenants', 'knotri_tasks', 'knotri_worker_scores', 'knotri_templates'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', protected);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (current_setting(''app.rls_bypass'', true) = ''on'')',
      protected || '_system', protected);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING ("spaceId" = NULLIF(current_setting(''app.space_id'', true), ''''))',
      protected || '_tenant', protected);
  END LOOP;
END $$;
