-- The household's target mix of asset classes (#148, investments walkthrough I7), in whole
-- percent adding up to 100. Null: none set.
ALTER TABLE "households" ADD COLUMN "allocation_target" jsonb;