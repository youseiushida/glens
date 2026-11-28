/** A single match surfaced by Google Lens. */
export interface LensMatch {
  /** Page title or image alt/aria text. */
  title: string;
  /**
   * Destination URL, read from the page data or, failing that, resolved via
   * the /goto redirect. Null when neither worked (Google throttles /goto).
   */
  url: string | null;
  /** Display source name, e.g. "Instagram". */
  source: string | null;
  /** Snippet / visible text. */
  snippet: string | null;
  /** Thumbnail URL (gstatic) or data: URI. */
  thumbnail: string | null;
  /** "web" = text/page result card, "image" = visual match tile. */
  kind: "web" | "image";
  /**
   * Google's redirect link for this match as a site-relative path
   * ("/goto?url=…"). Always present for harvested matches, even when `url`
   * is null; pass it to `gotoUrl()` for a clickable link or to
   * `resolveGoto()` to look the destination up later.
   */
  goto: string | null;
}

/** A related knowledge-graph entity chip. */
export interface LensEntity {
  name: string;
  /** The q= query Google associates with the entity. */
  query: string;
  /** Knowledge-graph mid, e.g. "/m/0fmpfc". */
  kgmid: string | null;
}

export interface LensResult {
  /** Final results page URL (google.com/search?...&udm=26). */
  resultsUrl: string;
  /** Best-effort AI guess text shown atop the results page. */
  summary: string | null;
  /** Related entity chips (kgmid-linked). */
  entities: LensEntity[];
  /** All harvested matches, in page order. */
  matches: LensMatch[];
}

export type Backend = "auto" | "browser" | "req";
export type Mode = "all" | "exact";

export interface SearchOptions {
  /** Which transport to use. Default "auto". */
  backend?: Backend;
  /** "all" (udm=26) or "exact" matches tab (udm=48). Default "all". */
  mode?: Mode;
  /** Interface language, e.g. "ja", "en". Default "ja". */
  lang?: string;
  /** Resolve /goto links to real URLs over HTTP. Default true. */
  resolveUrls?: boolean;
  /** Cap on returned matches (after de-dupe). Default none. */
  maxMatches?: number;
  /** Browser: run headless. Often blocked by Google; default false. */
  headless?: boolean;
  /** Directory for the persistent browser profile. Default ~/.glens/profile. */
  profileDir?: string;
  /** Milliseconds to wait for results render. Default 30000. */
  timeoutMs?: number;
  /** Chrome executable path (channel "chrome" is tried first). */
  chromePath?: string;
  /** Called with progress messages when verbose. */
  onLog?: (msg: string) => void;
}

export class LensBlockedError extends Error {
  constructor(
    message = "Google served an anti-bot challenge instead of results",
  ) {
    super(message);
    this.name = "LensBlockedError";
  }
}
