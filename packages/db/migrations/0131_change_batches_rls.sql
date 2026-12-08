-- Change batches (#205, #206, assistant walkthrough A2): only the member who made a batch sees it,
-- records it, or marks it reverted; its items go with it.

ALTER TABLE change_batches ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE change_batches FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY change_batches_own ON change_batches FOR ALL
  USING (household_id = fiscus_household() AND (SELECT fiscus_context_valid())
         AND member_id = fiscus_member())
  WITH CHECK (household_id = fiscus_household() AND (SELECT fiscus_context_valid())
              AND member_id = fiscus_member());
--> statement-breakpoint
CREATE TRIGGER change_batches_mark_write AFTER INSERT OR UPDATE OR DELETE ON change_batches
  FOR EACH ROW EXECUTE FUNCTION fiscus_mark_household_write();
--> statement-breakpoint
ALTER TABLE change_batch_items ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE change_batch_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY change_batch_items_own ON change_batch_items FOR ALL
  USING (household_id = fiscus_household() AND (SELECT fiscus_context_valid())
         AND EXISTS (SELECT 1 FROM change_batches b WHERE b.id = batch_id))
  WITH CHECK (household_id = fiscus_household() AND (SELECT fiscus_context_valid())
              AND EXISTS (SELECT 1 FROM change_batches b WHERE b.id = batch_id));
--> statement-breakpoint
CREATE TRIGGER change_batch_items_mark_write AFTER INSERT OR UPDATE OR DELETE ON change_batch_items
  FOR EACH ROW EXECUTE FUNCTION fiscus_mark_household_write();
--> statement-breakpoint
-- Like every key that keeps a row in its parent's household, deferrable (0122).
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.conname, c.conrelid::regclass AS tbl
    FROM pg_constraint c
    WHERE c.contype = 'f' AND c.conrelid = 'change_batches'::regclass AND NOT c.condeferrable
      AND cardinality(c.conkey) > 1
  LOOP
    EXECUTE format('ALTER TABLE %s ALTER CONSTRAINT %I DEFERRABLE INITIALLY IMMEDIATE', r.tbl, r.conname);
  END LOOP;
END $$;
