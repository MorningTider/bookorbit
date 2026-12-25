export const LIBRARY_CARE_SCOPES = ["books", "files", "disk", "moves"] as const;
export type LibraryCareScope = (typeof LIBRARY_CARE_SCOPES)[number];
export type LibraryCareIssue =
  | "duplicate"
  | "misplaced"
  | "mixedMedia"
  | "missing"
  | "unreadable"
  | "changed"
  | "orphan"
  | "epub"
  | "unchecked"
  | "metadata"
  | "series"
  | "progress"
  | "follow"
  | "relocated";
export interface LibraryCareFinding {
  bookId: number | null;
  title: string;
  path?: string;
  issues: LibraryCareIssue[];
  suggestedFolderId?: number;
  previousLibraryId?: number;
  movedAt?: string;
}
export interface LibraryCarePage {
  checked: number;
  items: LibraryCareFinding[];
  nextCursor: string | null;
}
