-- A task has to be rebuildable from its own rows after the process that ran it is gone.
-- `traceId` was kernel-only and lost on restart, which made the restored evidence fail its
-- expectation check; `body` keeps the dispatch message so polling can continue at the same handle.

ALTER TABLE "knotri_tasks" ADD COLUMN "traceId" TEXT;

ALTER TABLE "knotri_dispatches" ADD COLUMN "body" JSONB;
