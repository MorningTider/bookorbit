import type { EpubTocItem } from "./epub";

// XML 1.0 allows these whitespace controls and valid Unicode scalars.
export const EPUB_TOC_GROUP_LABEL_PATTERN = /^[\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]+$/u;

export const EPUB_TOC_MAX_GROUP_DEPTH = 32;

export interface EpubTocGroupStart {
  /** Zero-based source position: root entries, or preorder entries when flatten is true. */
  index: number;
  label: string;
  level?: number;
}

export interface EpubTocOrganization {
  bookId: number;
  fileId: number;
  sha256: string;
  entries: EpubTocItem[];
  suggestedGroups: EpubTocGroupStart[];
  suggestionSource: "existing" | "contents" | "headings" | "none";
}

export interface OrganizeEpubTocRequest {
  expectedSha256: string;
  flatten?: boolean;
  groups: EpubTocGroupStart[];
}

export interface OrganizeEpubTocResult {
  bookId: number;
  fileId: number;
  changed: boolean;
  groupCount: number;
}

/** Existing root entries become group headings, retaining their original opening links. */
export function groupEpubTocEntries(entries: readonly EpubTocItem[], groups: readonly EpubTocGroupStart[]): EpubTocItem[] {
  let previous = -1;
  let previousLevel = 0;
  for (const group of groups) {
    if (
      !Number.isInteger(group.index) ||
      !Number.isInteger(group.level ?? 1) ||
      (group.level ?? 1) < 1 ||
      (group.level ?? 1) > EPUB_TOC_MAX_GROUP_DEPTH ||
      (group.level ?? 1) > previousLevel + 1 ||
      group.index <= previous ||
      group.index >= entries.length ||
      !group.label.trim() ||
      !EPUB_TOC_GROUP_LABEL_PATTERN.test(group.label)
    ) {
      throw new Error("Invalid EPUB directory group boundary");
    }
    previous = group.index;
    previousLevel = group.level ?? 1;
  }
  const starts = new Map(groups.map((group) => [group.index, group]));
  const result: EpubTocItem[] = [];
  const parents: EpubTocItem[] = [];
  entries.forEach((entry, index) => {
    const group = starts.get(index);
    if (group) {
      parents.length = (group.level ?? 1) - 1;
      const current = { ...entry, label: group.label.trim(), children: entry.children?.length ? [...entry.children] : undefined };
      const parent = parents.at(-1);
      if (parent) (parent.children ??= []).push(current);
      else result.push(current);
      parents.push(current);
    } else if (parents.length) {
      (parents.at(-1)!.children ??= []).push(entry);
    } else result.push(entry);
  });
  return result;
}

export function flattenEpubTocEntries(entries: readonly EpubTocItem[]): { entry: EpubTocItem; depth: number; rootIndex: number }[] {
  const pending = entries.map((entry, rootIndex) => ({ entry, depth: 0, rootIndex })).reverse();
  const result: { entry: EpubTocItem; depth: number; rootIndex: number }[] = [];
  while (pending.length) {
    const item = pending.pop()!;
    const { children, ...entry } = item.entry;
    result.push({ ...item, entry });
    for (let index = (children?.length ?? 0) - 1; index >= 0; index--) {
      pending.push({ entry: children![index]!, depth: item.depth + 1, rootIndex: item.rootIndex });
    }
  }
  return result;
}
