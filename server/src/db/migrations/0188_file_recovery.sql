CREATE TABLE "file_recovery_copies" (
	"sequence" serial PRIMARY KEY NOT NULL,
	"id" uuid NOT NULL,
	"user_id" integer,
	"action" varchar(16) NOT NULL,
	"library_id" integer NOT NULL,
	"folder_id" integer NOT NULL,
	"book_id" integer NOT NULL,
	"file_id" integer NOT NULL,
	"absolute_path" varchar(4096) NOT NULL,
	"root" varchar(4096) NOT NULL,
	"size" bigint NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"after_sha256" varchar(64),
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"restored_at" timestamp with time zone,
	CONSTRAINT "file_recovery_copies_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "file_recovery_preferences" (
	"user_id" integer PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "file_recovery_copies" ADD CONSTRAINT "file_recovery_copies_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_recovery_preferences" ADD CONSTRAINT "file_recovery_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "file_recovery_user_seq_idx" ON "file_recovery_copies" USING btree ("user_id","sequence");--> statement-breakpoint
CREATE INDEX "file_recovery_expiry_idx" ON "file_recovery_copies" USING btree ("expires_at");