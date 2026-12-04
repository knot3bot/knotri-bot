-- After a restart, one pass asks for every unfinished task across all Spaces. Without this index
-- that query is a sequential scan of a table that only grows: one row per task anyone ever ran.

CREATE INDEX "knotri_tasks_state_updatedAt_idx" ON "knotri_tasks"("state", "updatedAt");
