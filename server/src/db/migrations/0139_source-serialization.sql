CREATE TABLE "book_serialization" (
	"file_id" integer PRIMARY KEY NOT NULL,
	"book_id" integer NOT NULL,
	"provider" varchar(30) NOT NULL,
	"source_book_id" varchar(100) NOT NULL,
	"source_title" varchar(1000) NOT NULL,
	"aliases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" varchar(20) DEFAULT 'unknown' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"file_hash" varchar(64) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "book_serialization_reads" (
	"user_id" integer NOT NULL,
	"file_id" integer NOT NULL,
	"seen_revision" integer DEFAULT 0 NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "book_serialization_reads_user_id_file_id_pk" PRIMARY KEY("user_id","file_id")
);
--> statement-breakpoint
ALTER TABLE "book_serialization" ADD CONSTRAINT "book_serialization_file_id_book_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."book_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "book_serialization" ADD CONSTRAINT "book_serialization_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "book_serialization_reads" ADD CONSTRAINT "book_serialization_reads_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "book_serialization_reads" ADD CONSTRAINT "book_serialization_reads_file_id_book_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."book_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "book_serialization_book_idx" ON "book_serialization" USING btree ("book_id");