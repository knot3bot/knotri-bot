-- One policy pack in force per Space.
--
-- Versions are kept forever: a task frozen last month ran under the version that was active then,
-- and "which rules were in force on that day" is only answerable if the old rows stayed. Only the
-- active one is unique, so two people publishing at the same moment cannot leave two floors standing.
CREATE UNIQUE INDEX "knotri_covenants_active_policy"
  ON "knotri_covenants" ("spaceId")
  WHERE scope = 'org' AND status = 'active';
