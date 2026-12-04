-- Which plan step an approval answers. Null keeps the older whole-task meaning, so existing rows
-- stay valid and the kernel treats them exactly as before.
ALTER TABLE "knotri_approvals" ADD COLUMN "actionKey" TEXT;

CREATE INDEX "knotri_approvals_taskId_actionKey_idx" ON "knotri_approvals"("taskId", "actionKey");
