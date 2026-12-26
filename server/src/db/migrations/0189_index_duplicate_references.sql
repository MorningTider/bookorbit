CREATE INDEX "ubrass_book_id_idx" ON "user_book_read_aloud_sync_settings" USING btree ("book_id");--> statement-breakpoint
CREATE INDEX "tts_book_prefs_book_idx" ON "tts_book_preferences" USING btree ("book_id");--> statement-breakpoint
CREATE INDEX "tts_reading_pos_file_idx" ON "tts_reading_position" USING btree ("book_file_id");--> statement-breakpoint
CREATE INDEX "upload_sessions_target_book_idx" ON "upload_sessions" USING btree ("target_book_id") WHERE "upload_sessions"."target_book_id" is not null;--> statement-breakpoint
CREATE INDEX "upload_sessions_result_book_idx" ON "upload_sessions" USING btree ("result_book_id") WHERE "upload_sessions"."result_book_id" is not null;--> statement-breakpoint
CREATE INDEX "book_source_jobs_result_book_idx" ON "book_source_jobs" USING btree ("result_book_id") WHERE "book_source_jobs"."result_book_id" is not null;--> statement-breakpoint
CREATE INDEX "book_source_jobs_resolution_book_idx" ON "book_source_jobs" USING btree (("import_resolution"->>'bookId')) WHERE "book_source_jobs"."import_resolution"->>'bookId' is not null;--> statement-breakpoint
CREATE INDEX "book_import_reviews_destination_book_idx" ON "book_import_reviews" USING btree ("destination_book_id") WHERE "book_import_reviews"."destination_book_id" is not null;--> statement-breakpoint
CREATE INDEX "book_import_reviews_result_book_idx" ON "book_import_reviews" USING btree ("result_book_id") WHERE "book_import_reviews"."result_book_id" is not null;