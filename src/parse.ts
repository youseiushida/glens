import { LensBlockedError, type LensEntity, type LensMatch } from "./types.ts";

const GOTO_BASE = "https://www.google.com";

/** True when the page has no harvestable results (challenge shell or sorry page). */
export function isBlockedPage(html: string): boolean {
  return !hasResults(html);
}

/** True when the page carries Lens result payloads. */
export function hasResults(html: string): boolean {
  return html.includes("<!--TgQPHd") || html.includes("/goto?url=");
}

/** Challenge/sorry markers seen only on the JS-verification shell. */
const SHELL_MARKERS = [
  "window.sgs",
  "SG_REL",
  "/sorry/index?",
  "recaptcha",
  "unusual traffic",
];

export function assertNotBlocked(html: string): void {
  if (hasResults(html)) return;
  const shell = SHELL_MARKERS.some((m) => html.includes(m));
  throw new LensBlockedError(
    shell
      ? "Google served an anti-bot challenge instead of results"
      : "No Lens results found in the response page",
  );
}

const unesc = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

const stripTags = (s: string) =>
  unesc(
    s.replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .replace(
        / (?=[぀-ヿ㐀-鿿＀-￯「」『』（）。、])|(?<=[぀-ヿ㐀-鿿＀-￯「」『』（）。、]) /g,
        "",
      ).trim(),
  );

const isArr = (v: unknown): v is unknown[] => Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";

function findGoto(v: unknown): string | null {
  if (isStr(v) && v.startsWith("/goto?url=")) return v;
  if (isArr(v)) {
    for (const e of v) {
      const g = findGoto(e);
      if (g) return g;
    }
  }
  return null;
}

/** Records embedded as <!--TgQPHd|||[JSON]--> comments. */
function* tqRecords(html: string): Generator<unknown[]> {
  const re = /<!--TgQPHd\|\|\|(\[[\s\S]*?)-->/g;
  for (const m of html.matchAll(re)) {
    try {
      const j = JSON.parse(unesc(m[1]));
      if (isArr(j)) yield j;
    } catch { /* skip malformed */ }
  }
}

/**
 * Card comment shape: [[uuid, meta]] where meta is an array whose members are
 * [title, snippet, faviconUrl, siteUrl, [siteName], gotoUrl, ...] and includes a
 * thumbnail sub-array [gstaticThumbUrl, "", [null,2], null, null, w, h, id].
 */
function cardMatches(html: string): LensMatch[] {
  const out: LensMatch[] = [];
  for (const rec of tqRecords(html)) {
    for (const inner of rec) {
      if (!isArr(inner)) continue;
      // card meta lives at index 1: [title, snippet, favicon, siteUrl, [siteName], goto, ...]
      const meta = inner[1];
      if (isArr(meta) && isStr(meta[0]) && findGoto(meta)) {
        const goto = findGoto(meta)!;
        const strings = meta.filter(isStr);
        const title = strings[0] ?? null;
        const snippet = isStr(meta[1]) && meta[1] !== title ? meta[1] : null;
        const siteUrl = strings.find((s) =>
          /^https?:\/\//.test(s) && !s.includes("gstatic.com")
        );
        const siteName = isArr(meta[4]) && isStr(meta[4][0])
          ? meta[4][0]
          : null;
        // thumbnail: nested array whose [0] is a gstatic images?q=tbn url
        let thumb: string | null = null;
        for (const e of meta) {
          if (isArr(e) && isStr(e[0]) && e[0].includes("images?q=tbn")) {
            thumb = e[0];
            break;
          }
        }
        out.push({
          title: title ?? siteName ?? "",
          url: null,
          source: siteName ?? (siteUrl ? new URL(siteUrl).hostname : null),
          snippet,
          thumbnail: thumb,
          kind: "web",
          goto,
        });
      }
    }
  }
  return out;
}

/** Direct page-URL records: [uuid, ..., favicon, name, n, realPageUrl, ...]. */
function directUrls(html: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rec of tqRecords(html)) {
    for (const inner of rec) {
      if (!isArr(inner) || !isStr(inner[0])) continue;
      for (const e of inner) {
        if (
          isStr(e) && /^https?:\/\//.test(e) && !e.includes("gstatic.com") &&
          !e.includes("google.")
        ) {
          map.set(inner[0], e);
        }
      }
    }
  }
  return map;
}

/** /goto anchors in the DOM (visual-match tiles and extra links). */
function anchorMatches(html: string, seen: Set<string>): LensMatch[] {
  const out: LensMatch[] = [];
  const re = /<a\b[^>]*href="(\/goto\?url=[^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  const attrRe = /<a\b[^>]*href="\/goto\?url=[^"]*"[^>]*>/g;
  const attrs = [...html.matchAll(attrRe)];
  let i = 0;
  for (const m of html.matchAll(re)) {
    const goto = unesc(m[1]);
    if (seen.has(goto)) continue;
    seen.add(goto);
    const tag = attrs[i++]?.[0] ?? "";
    const aria = /aria-label="([^"]*)"/.exec(tag)?.[1];
    const img = /<img\b[^>]*src="([^"]+)"/.exec(m[2])?.[1];
    const text = stripTags(m[2]);
    const label = aria
      ? unesc(aria).replace(
        /[.。]?\s*(新しいタブが開きます|Opens in a new tab)[.。]?\s*$/i,
        "",
      ).trim()
      : "";
    if (label.startsWith("/goto?")) continue;
    const thumb = img ? unesc(img) : null;
    const title = label || (text.startsWith("/goto?") ? "" : text);
    const isImg = !!thumb &&
      (thumb.startsWith("data:image") || thumb.includes("images?q=tbn"));
    if (!title && !thumb) continue; // hidden duplicate anchors
    out.push({
      title,
      url: null,
      source: null,
      snippet: text && text !== title && !text.startsWith("/goto?")
        ? text
        : null,
      thumbnail: thumb,
      kind: isImg ? "image" : "web",
      goto,
    });
  }
  return out;
}

/** Knowledge-graph entity chips: <a href="...&q=X&kgmid=Y..."><span class="I9S4yc">. */
function entities(html: string): LensEntity[] {
  const out: LensEntity[] = [];
  const seen = new Set<string>();
  const re =
    /<a\b[^>]*href="([^"]*\bq=([^"&]+)[^"]*)"[^>]*>[\s\S]*?<span\b[^>]*class="[^"]*I9S4yc[^"]*"[^>]*>([\s\S]*?)<\/span>/g;
  for (const m of html.matchAll(re)) {
    const href = unesc(m[1]);
    const kgmid = /[?&]kgmid=([^&]+)/.exec(href)?.[1] ?? null;
    const name = stripTags(m[3]);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      query: decodeURIComponent(unesc(m[2]).replace(/\+/g, " ")),
      kgmid,
    });
  }
  return out;
}

/** First-sentence AI summary: the <span> wrapping <strong class="rQesXe">. */
function summary(html: string): string | null {
  const i = html.indexOf('class="rQesXe');
  if (i < 0) return null;
  const start = html.lastIndexOf("<span", i);
  const end = html.indexOf("</span>", i);
  if (start < 0 || end < 0) return null;
  const text = stripTags(html.slice(start, end));
  return text || null;
}

export interface ParsedPage {
  summary: string | null;
  entities: LensEntity[];
  matches: LensMatch[];
}

export function parseResultsHtml(html: string): ParsedPage {
  assertNotBlocked(html);
  const matches = cardMatches(html);
  const seen = new Set(matches.map((m) => m.goto!).filter(Boolean));
  matches.push(...anchorMatches(html, seen));
  // Attach directly-known real URLs onto card gotos is not needed; resolution
  // happens later for every goto uniformly. Keep `directUrls` for future use.
  void directUrls;
  return { summary: summary(html), entities: entities(html), matches };
}

/** Resolve a /goto?url= link to its destination via the 302 Location. */
export async function resolveGoto(
  gotoPath: string,
  timeoutMs = 15000,
): Promise<string | null> {
  try {
    const res = await fetch(GOTO_BASE + gotoPath, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "User-Agent": "Mozilla/5.0" },
    });
    const loc = res.headers.get("location");
    await res.body?.cancel();
    return loc;
  } catch {
    return null;
  }
}

/** Fill `url` for all matches that carry a goto token. */
export async function resolveAll(
  matches: LensMatch[],
  concurrency = 6,
): Promise<void> {
  const unique = new Map<string, LensMatch[]>();
  for (const m of matches) {
    if (!m.goto) continue;
    const list = unique.get(m.goto) ?? [];
    list.push(m);
    unique.set(m.goto, list);
  }
  const entries = [...unique.entries()];
  for (let i = 0; i < entries.length; i += concurrency) {
    await Promise.all(
      entries.slice(i, i + concurrency).map(async ([g, ms]) => {
        const url = await resolveGoto(g);
        for (const m of ms) {
          m.url = url;
          if (url && !m.source) {
            try {
              m.source = new URL(url).hostname;
            } catch { /* keep null */ }
          }
        }
      }),
    );
  }
}
