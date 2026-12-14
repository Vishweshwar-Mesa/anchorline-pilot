export interface RawNews {
  source_id: string;
  external_id: string;
  url: string;
  headline: string;
  summary: string;
  body: string;
  published_at: string; // ISO UTC
  tickers: string[]; // provider-tagged or CIK-resolved tickers only (evidence)
  raw?: unknown;
}

export interface FetchOutcome {
  source_id: string;
  status: "ok" | "empty" | "error" | "skipped";
  count: number;
  note: string;
  items: RawNews[];
}

export interface NewsFetcher {
  id: string;
  fetch(since: Date, now: Date): Promise<RawNews[]>;
}

export const stripHtml = (s: string) =>
  s
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
