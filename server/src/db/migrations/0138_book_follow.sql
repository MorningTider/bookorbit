CREATE TABLE "book_follow_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"follow_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"book_id" integer NOT NULL,
	"operation" varchar(20) NOT NULL,
	"status" varchar(20) DEFAULT 'queued' NOT NULL,
	"phase" varchar(20) DEFAULT 'checking' NOT NULL,
	"done" integer DEFAULT 0 NOT NULL,
	"total" integer,
	"error" text,
	"cancel_requested" boolean DEFAULT false NOT NULL,
	"worker_id" varchar(36),
	"lease_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "book_follow_jobs_status_chk" CHECK ("book_follow_jobs"."status" in ('queued','running','needs-you','completed','failed','cancelled')),
	CONSTRAINT "book_follow_jobs_operation_chk" CHECK ("book_follow_jobs"."operation" in ('check','update','automatic'))
);
--> statement-breakpoint
CREATE TABLE "book_follows" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"book_id" integer NOT NULL,
	"file_id" integer NOT NULL,
	"provider" varchar(30) NOT NULL,
	"source_book_id" varchar(100) NOT NULL,
	"source_status" varchar(20) DEFAULT 'unknown' NOT NULL,
	"status_override" varchar(20),
	"status_evidence" varchar(200),
	"auto_enabled" boolean DEFAULT false NOT NULL,
	"checked_at" timestamp with time zone,
	"next_check_at" timestamp with time zone,
	"chapters" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"baseline_sha256" varchar(64),
	"available_chapters" integer DEFAULT 0 NOT NULL,
	"review_reason" varchar(100),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "book_follows_status_chk" CHECK ("book_follows"."source_status" in ('unknown','ongoing','completed') and ("book_follows"."status_override" is null or "book_follows"."status_override" in ('unknown','ongoing','completed')))
);
--> statement-breakpoint
ALTER TABLE "book_tags" ADD COLUMN "origin" varchar(30) DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "book_follow_jobs" ADD CONSTRAINT "book_follow_jobs_follow_id_book_follows_id_fk" FOREIGN KEY ("follow_id") REFERENCES "public"."book_follows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "book_follow_jobs" ADD CONSTRAINT "book_follow_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "book_follow_jobs" ADD CONSTRAINT "book_follow_jobs_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "book_follows" ADD CONSTRAINT "book_follows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "book_follows" ADD CONSTRAINT "book_follows_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "book_follows" ADD CONSTRAINT "book_follows_file_id_book_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."book_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "book_follow_jobs_user_time_idx" ON "book_follow_jobs" USING btree ("user_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "book_follow_jobs_user_status_time_idx" ON "book_follow_jobs" USING btree ("user_id","status","updated_at");--> statement-breakpoint
CREATE INDEX "book_follow_jobs_time_idx" ON "book_follow_jobs" USING btree ("updated_at","id");--> statement-breakpoint
CREATE INDEX "book_follow_jobs_follow_idx" ON "book_follow_jobs" USING btree ("follow_id");--> statement-breakpoint
CREATE INDEX "book_follow_jobs_book_idx" ON "book_follow_jobs" USING btree ("book_id");--> statement-breakpoint
CREATE INDEX "book_follow_jobs_queue_idx" ON "book_follow_jobs" USING btree ("status","id");--> statement-breakpoint
CREATE UNIQUE INDEX "book_follow_jobs_active_uidx" ON "book_follow_jobs" USING btree ("book_id") WHERE "book_follow_jobs"."status" in ('queued','running');--> statement-breakpoint
CREATE UNIQUE INDEX "book_follows_user_book_uidx" ON "book_follows" USING btree ("user_id","book_id");--> statement-breakpoint
CREATE INDEX "book_follows_book_idx" ON "book_follows" USING btree ("book_id");--> statement-breakpoint
CREATE INDEX "book_follows_file_idx" ON "book_follows" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "book_follows_due_idx" ON "book_follows" USING btree ("next_check_at","id") WHERE "book_follows"."auto_enabled" = true;