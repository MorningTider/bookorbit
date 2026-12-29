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
  const duplicate = /^chapter-duplicate:([1-9]\d{0,4}):([1-9]\d{0,4})$/.exec(error ?? "");
  if (duplicate) return { reason: "chapter-duplicate", position: Number(duplicate[1]), duplicatePosition: Number(duplicate[2]) };
  const invalid = /^(chapter-empty|chapter-image):([1-9]\d{0,4})$/.exec(error ?? "");
  if (invalid) return { reason: invalid[1]!, position: Number(invalid[2]) };
  if (error === "文件已有不同的原始来源，需要核对后关联") return { reason: "source-conflict" };
  if (error === "上次任务中断，请检查文件后重新发起" || error === "写入结果未确认，请核对原书与备份") return { reason: "commit-uncertain" };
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
  activateAfterCheck: boolean;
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
