import { and, eq, gt, ne, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../../db/schema';
import { bookFollowJobs as jobs } from '../../db/schema';

const laterJob = alias(jobs, 'later_follow_job');

export function laterFollowSuccess(db: NodePgDatabase<typeof schema>) {
  return db
    .select({ id: laterJob.id })
    .from(laterJob)
    .where(
      and(
        eq(laterJob.followId, jobs.followId),
        eq(laterJob.userId, jobs.userId),
        eq(laterJob.bookId, jobs.bookId),
        eq(laterJob.fileId, jobs.fileId),
        gt(laterJob.id, jobs.id),
        eq(laterJob.status, 'completed'),
        // A status-only check cannot confirm that a failed update is now complete.
        or(eq(jobs.operation, 'check'), ne(laterJob.operation, 'check'), and(gt(laterJob.chapterCountAfter, 0), eq(laterJob.availableChapters, 0))),
      ),
    );
}
