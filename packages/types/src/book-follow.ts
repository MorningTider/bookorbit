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
  | { state: "needs-review"; reason: "catalog-shrank" | "chapter-changed" | "missing-baseline"; position?: number; added: FollowChapter[] };

export function followReviewDetail(error?: string | null) {
  const length = /^chapter-length:([1-9]\d{0,4}):([1-9]\d{0,6}):(\d{1,9})$/.exec(error ?? "");
  if (length) return { reason: "chapter-length", position: Number(length[1]), expected: Number(length[2]), actual: Number(length[3]) };
  if (error === "新增章节正文与来源字数不符，可能为预览或不完整内容，未更新原文件") return { reason: "chapter-length" };
  const conflict = /^(chapter-changed|catalog-shrank|missing-baseline)(?::([1-9]\d{0,4}))?$/.exec(error ?? "");
  if (conflict) return { reason: conflict[1]!, position: conflict[2] ? Number(conflict[2]) : undefined };
  if (error === "本地文件发生变化，请重新核对目录映射") return { reason: "file-changed" };
  if (error === "目录包含受限章节，未更新原文件" || error === "新增目录包含受限章节，未更新原文件") return { reason: "restricted" };
  return null;
}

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
