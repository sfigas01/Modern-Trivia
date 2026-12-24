-- STE-346: the reveal waits for the host, so it no longer needs a deadline. A
-- deadline is still allowed there, because during a deploy the outgoing copy of the
-- app sets one.
ALTER TABLE "pub_games" DROP CONSTRAINT IF EXISTS "pub_games_step_timing";
--> statement-breakpoint
ALTER TABLE "pub_games" ADD CONSTRAINT "pub_games_step_timing" CHECK (
	CASE
		WHEN "step" IN ('LOBBY', 'FINAL_RESULTS') THEN num_nonnulls("step_deadline_at", "paused_remaining_ms") = 0
		WHEN "step" = 'REVEAL' THEN num_nonnulls("step_deadline_at", "paused_remaining_ms") <= 1
		ELSE num_nonnulls("step_deadline_at", "paused_remaining_ms") = 1
	END
);
