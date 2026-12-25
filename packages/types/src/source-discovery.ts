import type { MetadataCandidate } from "./metadata-fetch";

export type NovelSource = "fanqie" | "qidian";
export type SourceHealthState = "available" | "unconfigured" | "unavailable" | "disabled";

export interface SourceHealthResult {
  source: NovelSource | "github";
  state: SourceHealthState;
  durationMs: number;
  downloader?: SourceHealthState;
}

export interface SourceCatalogPage {
  title: string;
  total: number;
  excluded: number;
  webLocked: number;
  offset: number;
  nextOffset: number | null;
  chapters: {
    id: string;
    title: string;
    access: "public" | "restricted" | "web-locked";
    sampleUrl?: string;
  }[];
}

export interface SourceSearchPage {
  items: MetadataCandidate[];
  nextOffset: number | null;
}
