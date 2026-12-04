-- A handoff is a small document: the part of a parent's plan a child takes over, the boundaries it
-- must keep, and the window in which it may be accepted. Storing it whole means a receiver can be
-- given exactly what was issued, and the digest lets anyone compare it without reading the plan.

CREATE TABLE "knotri_handoffs" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "parentTaskId" TEXT NOT NULL,
    "childTaskId" TEXT NOT NULL,
    "objective" TEXT NOT NULL,
    "stepIds" TEXT[],
    "envelope" JSONB NOT NULL,
    "envelopeDigest" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "knotri_handoffs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "knotri_handoffs_childTaskId_key" ON "knotri_handoffs"("childTaskId");
CREATE INDEX "knotri_handoffs_spaceId_parentTaskId_createdAt_idx" ON "knotri_handoffs"("spaceId", "parentTaskId", "createdAt");
CREATE INDEX "knotri_handoffs_spaceId_expiresAt_idx" ON "knotri_handoffs"("spaceId", "expiresAt");

ALTER TABLE "knotri_handoffs" ADD CONSTRAINT "knotri_handoffs_parentTaskId_fkey" FOREIGN KEY ("parentTaskId") REFERENCES "knotri_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "knotri_handoffs" ADD CONSTRAINT "knotri_handoffs_childTaskId_fkey" FOREIGN KEY ("childTaskId") REFERENCES "knotri_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
