-- Quarantine was a door that only closed: a worker with three red-line hits in a row left the
-- rotation and nothing in the product could bring it back. This table is the other direction, and
-- it is a record rather than a flag: who released it, when, why, and what the streak was. The
-- counter restarts from "clearedAt", so the same rule that took it out can take it out again.

CREATE TABLE "knotri_worker_clearances" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "workerNodeId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "clearedBy" TEXT NOT NULL,
    "clearedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "violations" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "knotri_worker_clearances_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "knotri_worker_clearances_spaceId_workerNodeId_clearedAt_idx"
  ON "knotri_worker_clearances"("spaceId", "workerNodeId", "clearedAt");

-- Same shape as the other Space-owning knotri tables: a tenant policy for the Space the connection
-- set, and a system policy for the explicit cross-Space bypass.
DO $$
BEGIN
  ALTER TABLE "knotri_worker_clearances" ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "knotri_worker_clearances_system" ON "knotri_worker_clearances"
    USING (current_setting('app.rls_bypass', true) = 'on');
  CREATE POLICY "knotri_worker_clearances_tenant" ON "knotri_worker_clearances"
    USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
END $$;
