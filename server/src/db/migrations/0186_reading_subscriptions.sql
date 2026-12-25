CREATE TABLE "reading_alert_deliveries" (
	"user_id" integer NOT NULL,
	"event_key" varchar(120) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reading_alert_deliveries_user_id_event_key_pk" PRIMARY KEY("user_id","event_key")
);
--> statement-breakpoint
CREATE TABLE "reading_alert_preferences" (
	"user_id" integer PRIMARY KEY NOT NULL,
	"updates" boolean DEFAULT true NOT NULL,
	"failures" boolean DEFAULT true NOT NULL,
	"completions" boolean DEFAULT true NOT NULL,
	"new_books" boolean DEFAULT true NOT NULL,
	"digest" boolean DEFAULT false NOT NULL,
	"in_app" boolean DEFAULT true NOT NULL,
	"desktop" boolean DEFAULT false NOT NULL,
	"digest_email" boolean DEFAULT false NOT NULL,
	"enabled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_digest_at" timestamp with time zone DEFAULT now() NOT NULL,
	"next_scan_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reading_subscriptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"author_id" integer,
	"series_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reading_subscriptions_target_chk" CHECK (num_nonnulls("reading_subscriptions"."author_id", "reading_subscriptions"."series_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "reading_alert_deliveries" ADD CONSTRAINT "reading_alert_deliveries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reading_alert_preferences" ADD CONSTRAINT "reading_alert_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reading_subscriptions" ADD CONSTRAINT "reading_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reading_subscriptions" ADD CONSTRAINT "reading_subscriptions_author_id_authors_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."authors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reading_subscriptions" ADD CONSTRAINT "reading_subscriptions_series_id_book_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."book_series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reading_alert_deliveries_created_idx" ON "reading_alert_deliveries" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "reading_alert_preferences_scan_idx" ON "reading_alert_preferences" USING btree ("next_scan_at","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "reading_subscriptions_author_uidx" ON "reading_subscriptions" USING btree ("user_id","author_id");--> statement-breakpoint
CREATE UNIQUE INDEX "reading_subscriptions_series_uidx" ON "reading_subscriptions" USING btree ("user_id","series_id");--> statement-breakpoint
CREATE INDEX "reading_subscriptions_user_idx" ON "reading_subscriptions" USING btree ("user_id","id");--> statement-breakpoint
CREATE INDEX "reading_subscriptions_author_idx" ON "reading_subscriptions" USING btree ("author_id");--> statement-breakpoint
CREATE INDEX "reading_subscriptions_series_idx" ON "reading_subscriptions" USING btree ("series_id");