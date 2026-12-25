export type ReadingSubscriptionKind = "author" | "series";
export interface ReadingSubscription {
  kind: ReadingSubscriptionKind;
  targetId: number;
  name: string;
}
export interface ReadingAlertOptions {
  updates: boolean;
  failures: boolean;
  completions: boolean;
  newBooks: boolean;
  digest: boolean;
  inApp: boolean;
  desktop: boolean;
  digestEmail: boolean;
}
export interface ReadingSubscriptionPage {
  items: ReadingSubscription[];
  total: number;
  options: ReadingAlertOptions;
  emailAvailable: boolean;
}
