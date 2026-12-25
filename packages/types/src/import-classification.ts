export const IMPORT_CLASSIFICATION_FIELDS = ["title", "author", "path", "genre"] as const;

export type ImportClassificationField = (typeof IMPORT_CLASSIFICATION_FIELDS)[number];

export interface ImportClassificationRule {
  field: ImportClassificationField;
  contains: string;
  genres: string[];
  tags: string[];
  series?: string;
}
