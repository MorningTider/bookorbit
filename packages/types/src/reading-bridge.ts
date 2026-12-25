export interface ReadingBridgeRecap {
  outcome: "ready" | "not-configured" | "no-progress" | "no-completed-section" | "unavailable";
  sectionCount: number;
  summary: string;
  characters: string[];
  relations: { from: string; to: string; label: string }[];
}

export interface ReadingBridgeChapter {
  title: string;
  bookId: number;
  fileId: number;
  format: string;
  location: { cfi: string } | { at: number };
}

export interface ReadingBridgeChapters {
  sourceTitle: string | null;
  match: ReadingBridgeChapter | null;
  chapters: ReadingBridgeChapter[];
  total: number;
}
