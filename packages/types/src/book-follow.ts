export type SerializationStatus = "unknown" | "ongoing" | "completed";

export interface BookSerializationBadge {
  viewerId: number;
  bookId: number;
  fileId: number;
  status: SerializationStatus;
  revision: number;
  fileHash: string;
  unreadUpdate: boolean;
}
export interface BookSerializationReadRequest {
  viewerId: number;
  fileId: number;
  revision: number;
  fileHash: string;
}

export interface FollowChapter {
  id: string;
  title: string;
  restricted?: boolean;
  webReaderLocked?: boolean;
}

export interface FollowCatalog {
  provider: string;
  sourceBookId: string;
  title: string;
  status: SerializationStatus;
  statusEvidence: string | null;
  chapters: FollowChapter[];
  restrictedChapters: number;
}

export interface FollowChapterSnapshot extends FollowChapter {
  href: string;
  sha256: string;
}

export type FollowComparison =
  | { state: "current"; added: FollowChapter[] }
  | { state: "available"; added: FollowChapter[] }
  | { state: "needs-review"; reason: "catalog-shrank" | "chapter-changed" | "missing-baseline"; added: FollowChapter[] };

export interface BookFollowSettings {
  fileId: number;
  sourceBookId: string;
  autoEnabled?: boolean;
  statusOverride?: SerializationStatus | null;
  resetBaseline?: boolean;
}

export interface BookFollowState {
  id: number;
  bookId: number;
  fileId: number;
  provider: string;
  sourceBookId: string;
  sourceStatus: SerializationStatus;
  statusOverride: SerializationStatus | null;
  effectiveStatus: SerializationStatus;
  statusEvidence: string | null;
  autoEnabled: boolean;
  checkedAt: string | null;
  nextCheckAt: string | null;
  chapterCount: number;
  availableChapters: number;
  reviewReason: string | null;
}

export interface BookFollowResponse {
  readOnly?: boolean;
  downloadEnabled: boolean;
  follow: BookFollowState | null;
  candidates: { sourceBookId: string }[];
  files: { id: number; name: string }[];
  job: { id: number; status: string; phase: string; done: number; total: number | null; error: string | null } | null;
}
