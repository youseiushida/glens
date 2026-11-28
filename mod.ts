import { parseResultsHtml, resolveAll } from "./src/parse.ts";
import { searchViaBrowser } from "./src/browser.ts";
import { searchViaHttp } from "./src/req.ts";
import {
  LensBlockedError,
  type LensResult,
  type SearchOptions,
} from "./src/types.ts";

export * from "./src/types.ts";
export {
  gotoUrl,
  isBlockedPage,
  parseResultsHtml,
  resolveAll,
  resolveGoto,
} from "./src/parse.ts";
export { defaultProfileDir, jarPath, loadJar } from "./src/session.ts";

/** Drop duplicates sharing the same resolved URL, keeping the richer entry. */
function dedupe(matches: import("./src/types.ts").LensMatch[]): typeof matches {
  const seen = new Map<string, number>();
  const out: typeof matches = [];
  for (const m of matches) {
    const key = m.url ?? m.goto ??
      `${m.kind}:${m.title}:${m.thumbnail?.length}`;
    const prev = seen.get(key);
    if (prev === undefined) {
      seen.set(key, out.push(m) - 1);
    } else {
      const cur = out[prev];
      const score = (x: typeof m) =>
        (x.title ? 2 : 0) + (x.snippet ? 1 : 0) + (x.thumbnail ? 1 : 0) +
        (x.kind === "image" ? 0.5 : 0);
      if (score(m) > score(cur)) out[prev] = m;
    }
  }
  return out;
}

/**
 * Reverse-image-search an image with Google Lens.
 *
 * `image` may be a local file path or a public http(s) image URL.
 * Google only serves Lens results to sessions holding cookies minted by a
 * real browser, so the default "auto" backend first tries plain HTTP with the
 * saved cookie jar and falls back to driving the installed Chrome via a
 * persistent profile (which shows a window and refreshes the jar). "req"
 * never opens a browser and fails when the jar is missing or rejected.
 */
export async function search(
  image: string,
  opts: SearchOptions = {},
): Promise<LensResult> {
  const backend = opts.backend ?? "auto";
  const log = opts.onLog ?? (() => {});

  let out: { html: string; resultsUrl: string } | null = null;
  let err: unknown = null;
  if (backend === "req" || backend === "auto") {
    try {
      out = await searchViaHttp(image, opts);
    } catch (e) {
      err = e;
      if (backend === "req") throw e;
      log(
        `req backend unavailable (${
          e instanceof Error ? e.message : e
        }); falling back to browser`,
      );
    }
  }
  if (!out) {
    if (backend === "req") throw err ?? new LensBlockedError();
    out = await searchViaBrowser(image, opts);
  }

  const parsed = parseResultsHtml(out.html);
  let matches = parsed.matches;
  const pending = matches.filter((m) => !m.url && m.goto).length;
  log(`${matches.length - pending}/${matches.length} URLs found in the page`);
  if (pending && (opts.resolveUrls ?? true)) {
    log(`resolving ${pending} remaining /goto links …`);
    await resolveAll(matches);
    const left = matches.filter((m) => !m.url && m.goto).length;
    if (left) log(`${left} links left unresolved (Google throttles /goto)`);
  }
  matches = dedupe(matches);
  if (opts.maxMatches && matches.length > opts.maxMatches) {
    matches = matches.slice(0, opts.maxMatches);
  }
  return {
    resultsUrl: out.resultsUrl,
    summary: parsed.summary,
    entities: parsed.entities,
    matches,
  };
}
