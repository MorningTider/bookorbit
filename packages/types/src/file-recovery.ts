export const RECOVERY_DAYS = 7;
export type RecoveryAction = "delete" | "merge" | "toc";
export interface RecoveryItem {
  id: string;
  name: string;
  action: RecoveryAction;
  bookId: number;
  libraryId: number;
  size: number;
  savedAt: string;
  expiresAt: string;
  restoredAt: string | null;
}
export interface RecoveryPage {
  enabled: boolean;
  items: RecoveryItem[];
  next: string | null;
}
export interface RecoveryPreview extends RecoveryItem {
  relativePath: string;
  library: string;
  allowed: boolean;
  reason: "already-restored" | "changed" | "occupied" | "unavailable" | "missing" | null;
}
