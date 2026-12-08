ALTER TABLE "member_moves" ADD COLUMN "removed_by_member_id" uuid;--> statement-breakpoint

-- Removing a member (#266, ADR 0012 §Departures item 6) starts the same move, for them. The api
-- starts it as the person removed, as it does when they move out; the row names the owner who
-- removed them, and the database checks that's a current owner of that household, not them.
CREATE FUNCTION fiscus_can_remove_member(p_household uuid, p_member uuid, p_by uuid)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT p_by IS DISTINCT FROM p_member AND EXISTS (
      SELECT 1 FROM household_members m
      WHERE m.id = p_by AND m.household_id = p_household AND m.left_at IS NULL
        AND m.role = 'owner' AND m.user_id IS NOT NULL
    )
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_can_remove_member(uuid, uuid, uuid) OWNER TO fiscus_definer;
--> statement-breakpoint
DROP POLICY member_moves_insert ON member_moves;
--> statement-breakpoint
CREATE POLICY member_moves_insert ON member_moves FOR INSERT WITH CHECK (
  household_id = fiscus_household() AND (SELECT fiscus_context_valid())
  AND member_id = fiscus_member() AND status = 'pending' AND step = 0 AND plan IS NULL
  AND attempts = 0 AND lease_until IS NULL
  AND fiscus_can_move_out(from_household_id, from_member_id)
  AND (removed_by_member_id IS NULL
       OR fiscus_can_remove_member(from_household_id, from_member_id, removed_by_member_id))
);
--> statement-breakpoint

-- Whether a member of the context's household is on their way out (moving, or being removed): a
-- yes or no for the household they're leaving, so an owner can't remove them twice. Never where.
CREATE FUNCTION fiscus_member_leaving(p_member uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM member_moves mm
      WHERE mm.from_member_id = p_member AND mm.status IN ('pending', 'moving')
        AND mm.from_household_id = fiscus_household() AND fiscus_context_valid()
    )
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_member_leaving(uuid) OWNER TO fiscus_definer;
