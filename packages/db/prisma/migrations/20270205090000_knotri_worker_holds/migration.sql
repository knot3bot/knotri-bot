-- Quarantine is derived from the record: three covenant violations in a row and the router stops
-- offering the worker. That is the right rule for a pattern, and the wrong one for the person who
-- has just watched a worker do something they will not accept. A hold is that person's decision,
-- stored as one row: who stopped it, when, why, and — in the same row — who released it and when.
--
-- `releasedAt` is the whole state: a row with no release is in force. `reason` and `heldBy` are
-- never overwritten, so the pair still reads as a decision after it has been undone.

CREATE TABLE "knotri_worker_holds" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "workerNodeId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "heldBy" TEXT NOT NULL,
    "heldAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedBy" TEXT,
    "releasedAt" TIMESTAMP(3),

    CONSTRAINT "knotri_worker_holds_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "knotri_worker_holds_spaceId_workerNodeId_heldAt_idx"
  ON "knotri_worker_holds"("spaceId", "workerNodeId", "heldAt");

-- Two holds in force at once would make "why is this stopped" have two answers. The database
-- enforces one; the API still refuses a second hold so the caller gets a sentence, not a P2002.
CREATE UNIQUE INDEX "knotri_worker_holds_active_key"
  ON "knotri_worker_holds"("spaceId", "workerNodeId")
  WHERE "releasedAt" IS NULL;

-- Same shape as the other Space-owning knotri tables: a tenant policy for the Space the connection
-- set, and a system policy for the explicit cross-Space bypass.
DO $$
BEGIN
  ALTER TABLE "knotri_worker_holds" ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "knotri_worker_holds_system" ON "knotri_worker_holds"
    USING (current_setting('app.rls_bypass', true) = 'on');
  CREATE POLICY "knotri_worker_holds_tenant" ON "knotri_worker_holds"
    USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
END $$;
