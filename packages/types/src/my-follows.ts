import type { SerializationStatus } from "./book-follow";

export type MyFollowFilter = "all" | "enabled" | "paused" | "available" | "review" | "completed" | "failed";
export type MyFollowAction = "check" | "enable" | "pause" | "interval";
export interface MyFollowBatch {
  bookIds: number[];
  action: MyFollowAction;
  intervalHours?: number;
}
export type MyFollowOutcome = "accepted" | "unavailable" | "busy" | "review" | "not-ongoing" | "capacity" | "read-only";
export interface MyFollowBatchResult {
  bookId: number;
  outcome: MyFollowOutcome;
  jobId?: number;
}
export interface FollowUpdateTarget {
  bookId: number;
  fileId: number;
  href: string;
  title: string;
}
export interface MyFollowItem {
  bookId: number;
  fileId: number;
  title: string;
  libraryName: string;
  editable: boolean;
  readOnly: boolean;
  sourceBookId: string;
  sourceStatus: SerializationStatus;
  statusOverride: SerializationStatus | null;
  autoEnabled: boolean;
  activateAfterCheck: boolean;
  intervalHours: number;
  checkedAt: string | null;
  nextCheckAt: string | null;
  chapterCount: number;
  availableChapters: number;
  reviewReason: string | null;
  lastJobStatus: string | null;
  lastError: string | null;
  update: FollowUpdateTarget | null;
}
export interface FollowRun {
  id: number;
  operation: string;
  result: string;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
  error: string | null;
  chapterCountBefore: number | null;
  chapterCountAfter: number | null;
  availableChapters: number | null;
  firstAddedTitle: string | null;
}
export interface FollowComparisonPreview {
  localCount: number;
  sourceCount: number;
  position: number;
  sourceTitle: string;
  localChanged: boolean;
  rows: {
    position: number;
    local: string | null;
    source: string | null;
    state: "same" | "renamed" | "changed" | "added" | "missing" | "unverified";
  }[];
}
export interface MyFollowsPage {
  items: MyFollowItem[];
  activeJobIds: number[];
  total: number;
  downloadEnabled: boolean;
}
