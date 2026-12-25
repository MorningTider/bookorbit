import type { ImportResolution } from "./import-review";

export type BookSourceBulkAction = "retry" | "delete-records" | "delete-books" | "delete-both";
export interface BookSourceBulkRequest {
  ids: number[];
  action: BookSourceBulkAction;
  confirmed?: boolean;
}
export interface BookSourceBulkResult {
  results: {
    id: number;
    outcome: "completed" | "skipped" | "failed";
    message?: string;
    reason?: "not-retryable" | "active-task" | "no-imported-book" | "shared-cache-retained";
  }[];
}
export interface BookSourceAliasHint {
  sourceBookId: string;
  title: string;
}
export interface BookSourceAliasHints {
  hints: BookSourceAliasHint[];
}
export interface ChapterAcquisitionRequest {
  bookId: string;
  folderId?: number;
  importResolution?: ImportResolution;
}

export interface FanqieAcquisitionRequest extends ChapterAcquisitionRequest {
  autoFollow?: boolean;
}

export interface BookSourceStatus {
  github?: { enabled: boolean; configured: boolean; repositoryCount: number };
  qidian?: { enabled?: boolean; configured: boolean; format: "epub"; scope: "public-free-volumes" };
  fanqie: { enabled?: boolean; configured: boolean; format: "epub" };
}

export type BookSourceJobStatus = "queued" | "downloading" | "importing" | "completed" | "failed" | "cancelled" | "awaiting_choice";
export interface BookSourceJobProgress {
  phase: "preparing" | "downloading" | "validating";
  downloadedBytes?: number;
  totalBytes?: number;
  completedChapters?: number;
  totalChapters?: number;
  title?: string;
}
export interface BookSourceJob {
  autoFollow?: boolean;
  id: number;
  libraryId: number;
  sourceBookId: string;
  source?: string;
  title: string;
  status: BookSourceJobStatus;
  retryable: boolean;
  attempts: number;
  progress?: BookSourceJobProgress;
  cancelRequested: boolean;
  resultBookId: number | null;
  reviewId?: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface BookSourceJobPage {
  items: BookSourceJob[];
  nextCursor: number | null;
}

export interface PublicChapterRule {
  key: string;
  label: string;
  origin: string;
  bookPath: string;
  catalogPath: string;
  titleSelector: string;
  authorSelector: string;
  chapterLinkSelector: string;
  chapterPublicSelector: string;
  chapterRestrictedSelector: string;
  chapterHeadingSelector: string;
  publicPageSelector: string;
  restrictedPageSelector: string;
  contentSelector: string;
}
export interface PublicChapterSource {
  key: string;
  label: string;
}
export interface RuleChapterAcquisitionRequest {
  source: string;
  bookId: string;
  folderId?: number;
}
export interface PublicChapterRulesUpdate {
  sources: PublicChapterRule[];
}

export interface BookSourceRetryRequest {
  confirmedImportNotCompleted?: true;
}
