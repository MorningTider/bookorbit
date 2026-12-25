CREATE TABLE "abs_listening" (
	"user_id" integer NOT NULL,
	"book_id" integer NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "abs_listening_user_id_book_id_pk" PRIMARY KEY("user_id","book_id")
);
--> statement-breakpoint
ALTER TABLE "book_source_jobs" ADD COLUMN "auto_follow" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "book_follow_jobs" ADD COLUMN "file_id" integer;--> statement-breakpoint
ALTER TABLE "book_follow_jobs" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "book_follow_jobs" ADD COLUMN "ended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "book_follow_jobs" ADD COLUMN "result" varchar(20);--> statement-breakpoint
ALTER TABLE "book_follow_jobs" ADD COLUMN "chapter_count_before" integer;--> statement-breakpoint
ALTER TABLE "book_follow_jobs" ADD COLUMN "chapter_count_after" integer;--> statement-breakpoint
ALTER TABLE "book_follow_jobs" ADD COLUMN "available_chapters" integer;--> statement-breakpoint
ALTER TABLE "book_follow_jobs" ADD COLUMN "first_added_href" text;--> statement-breakpoint
ALTER TABLE "book_follow_jobs" ADD COLUMN "first_added_title" text;--> statement-breakpoint
ALTER TABLE "book_follow_jobs" ADD COLUMN "previous_status" varchar(20);--> statement-breakpoint
ALTER TABLE "book_follow_jobs" ADD COLUMN "source_status" varchar(20);--> statement-breakpoint
ALTER TABLE "book_follows" ADD COLUMN "interval_hours" integer DEFAULT 6 NOT NULL;--> statement-breakpoint
ALTER TABLE "book_follows" ADD COLUMN "activate_after_check" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "abs_listening" ADD CONSTRAINT "abs_listening_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "abs_listening" ADD CONSTRAINT "abs_listening_progress_fk" FOREIGN KEY ("user_id","book_id") REFERENCES "public"."audiobook_progress"("user_id","book_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "book_follow_jobs_follow_user_id_idx" ON "book_follow_jobs" USING btree ("follow_id","user_id","id");--> statement-breakpoint
CREATE INDEX "book_follow_jobs_ended_idx" ON "book_follow_jobs" USING btree ("ended_at","id") WHERE "book_follow_jobs"."ended_at" is not null;--> statement-breakpoint
CREATE INDEX "book_follows_user_updated_idx" ON "book_follows" USING btree ("user_id","updated_at","id");--> statement-breakpoint
ALTER TABLE "book_follows" ADD CONSTRAINT "book_follows_interval_chk" CHECK ("book_follows"."interval_hours" between 1 and 168);