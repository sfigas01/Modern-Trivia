-- STE-336: pub mode data model. Additive only: every existing room reads as
-- 'turns', and nothing writes to the new tables until pub mode ships.
--
-- 0024 is skipped on purpose: the unmerged branch codex/ste-303-qa-first-pipeline
-- uses it. The runner goes by filename, so the gap is harmless.
DO $$
BEGIN
	CREATE TYPE "public"."room_mode" AS ENUM ('turns', 'pub');
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$
BEGIN
	CREATE TYPE "public"."pub_step" AS ENUM ('LOBBY', 'GET_READY', 'QUESTION', 'REVEAL', 'LEADERBOARD', 'FINAL_RESULTS');
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$
BEGIN
	CREATE TYPE "public"."pub_verdict" AS ENUM ('CORRECT', 'INCORRECT');
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE "rooms"
	ADD COLUMN IF NOT EXISTS "mode" "room_mode" DEFAULT 'turns' NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "pub_games" (
	"room_id" uuid PRIMARY KEY NOT NULL,
	"step" "pub_step" DEFAULT 'LOBBY' NOT NULL,
	"step_deadline_at" timestamp with time zone,
	"paused_remaining_ms" integer,
	"question_count" integer DEFAULT 20 NOT NULL,
	"host_plays" boolean DEFAULT true NOT NULL,
	CONSTRAINT "pub_games_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE cascade,
	CONSTRAINT "pub_games_question_count_positive" CHECK ("question_count" > 0),
	CONSTRAINT "pub_games_paused_remaining_nonnegative" CHECK ("paused_remaining_ms" >= 0),
	CONSTRAINT "pub_games_step_timing" CHECK (
		num_nonnulls("step_deadline_at", "paused_remaining_ms") =
		CASE WHEN "step" IN ('LOBBY', 'FINAL_RESULTS') THEN 0 ELSE 1 END
	)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "pub_answers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"question_id" varchar NOT NULL,
	"player_id" uuid NOT NULL,
	"answer_text" text NOT NULL,
	"arrived_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answer_ms" integer NOT NULL,
	"verdict" "pub_verdict" NOT NULL,
	"points" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "pub_answers_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE cascade,
	CONSTRAINT "pub_answers_player_id_room_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "room_players"("id") ON DELETE cascade,
	CONSTRAINT "pub_answers_answer_ms_nonnegative" CHECK ("answer_ms" >= 0),
	CONSTRAINT "pub_answers_points_nonnegative" CHECK ("points" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_pub_answers_room_question_player" ON "pub_answers" USING btree ("room_id", "question_id", "player_id");
