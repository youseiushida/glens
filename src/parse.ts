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
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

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

const isHttp = (v: unknown): v is string => isStr(v) && /^https?:\/\//.test(v);

interface TqRecord {
  /** Offset of the comment in the page. */
  at: number;
  json: unknown[];
}

/** Records embedded as <!--TgQPHd|||[JSON]--> comments, in page order. */
function tqRecords(html: string): TqRecord[] {
  const out: TqRecord[] = [];
  const re = /<!--TgQPHd\|\|\|(\[[\s\S]*?)-->/g;
  for (const m of html.matchAll(re)) {
    try {
      const j = JSON.parse(unesc(m[1]));
      if (isArr(j) && j.length) out.push({ at: m.index, json: j });
    } catch { /* skip malformed */ }
  }
  return out;
}

/** Destination details Google embeds in the page next to a /goto link. */
interface Embedded {
  url: string;
  title: string | null;
  source: string | null;
}

/**
 * Card comment shape: [[uuid, meta]] where meta is an array whose members are
 * [title, snippet, faviconUrl, siteUrl, [siteName], gotoUrl, ...] and includes a
 * thumbnail sub-array [gstaticThumbUrl, "", [null,2], null, null, w, h, id].
 */
function cardMatches(records: TqRecord[]): LensMatch[] {
  const out: LensMatch[] = [];
  for (const { json: rec } of records) {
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

/**
 * Tile tuple inside a top-carousel record:
 * [imgId, docId, thumbUrl, w, h, imageUrl, W, H, pageUrl, title, null, domain].
 */
function tileTuple(v: unknown, depth = 0): Embedded | null {
  if (!isArr(v) || depth > 4) return null;
  if (
    v.length >= 9 && isStr(v[0]) && isHttp(v[2]) && typeof v[3] === "number" &&
    isHttp(v[5]) && isHttp(v[8])
  ) {
    return {
      url: v[8],
      title: isStr(v[9]) ? unesc(v[9]) : null,
      source: isStr(v[11]) ? v[11] : null,
    };
  }
  for (const e of v) {
    const t = tileTuple(e, depth + 1);
    if (t) return t;
  }
  return null;
}

/** Cut the JSON array starting at `start` out of surrounding script text. */
function sliceJsonArray(s: string, start: number): string | null {
  let depth = 0, inStr = false;
  const end = Math.min(s.length, start + 20000);
  for (let i = start; i < end; i++) {
    const c = s[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "[" || c === "{") depth++;
    else if ((c === "]" || c === "}") && --depth === 0) {
      return s.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * Visual-match grid data kept in a script blob, keyed by tile doc id:
 * [0, docId, [thumb,h,w], [image,h,w], null, 0,
 *  {"2003": [null, refId, pageUrl, title, ..., siteName(12), ..., domain(17)]}].
 */
function gridData(html: string): Map<string, Embedded> {
  const map = new Map<string, Embedded>();
  for (const m of html.matchAll(/\[0,"([\w-]{8,40})",\["https?:\/\//g)) {
    const raw = sliceJsonArray(html, m.index);
    if (!raw) continue;
    try {
      const arr = JSON.parse(raw) as unknown[];
      const obj = arr.find((e) => e && typeof e === "object" && !isArr(e)) as
        | Record<string, unknown>
        | undefined;
      const info = obj?.["2003"];
      if (!isArr(info) || !isHttp(info[2])) continue;
      const source = isStr(info[12]) ? info[12] : info[17];
      map.set(m[1], {
        url: info[2],
        title: isStr(info[3]) ? unesc(info[3]) : null,
        source: isStr(source) ? source : null,
      });
    } catch { /* not the shape we expect */ }
  }
  return map;
}

/** Last element of an offset-sorted list lying strictly inside (lo, hi). */
function lastBetween<T extends { at: number }>(
  list: T[],
  lo: number,
  hi: number,
): T | null {
  let found: T | null = null;
  for (const e of list) {
    if (e.at >= hi) break;
    if (e.at > lo) found = e;
  }
  return found;
}

/**
 * Real destinations Google ships inside the page, keyed by /goto token.
 * Resolving /goto over HTTP is throttled for a couple of minutes after a
 * search, so these are the primary source of `LensMatch.url`.
 */
function embeddedByGoto(
  html: string,
  records: TqRecord[],
): Map<string, Embedded> {
  const map = new Map<string, Embedded>();

  // Web cards: a [uuid, null, null, 0, favicon, siteName, n, pageUrl] record
  // directly precedes the card record that carries the goto token.
  for (let i = 1; i < records.length; i++) {
    const card = records[i].json[0];
    const direct = records[i - 1].json[0];
    if (!isArr(card) || !isArr(direct) || !isArr(card[1])) continue;
    if (!isStr(card[0]) || direct[0] !== card[0] || !isHttp(direct[7])) {
      continue;
    }
    const goto = findGoto(card[1]);
    if (goto) {
      map.set(goto, {
        url: direct[7],
        title: null,
        source: isStr(direct[5]) && direct[5] ? direct[5] : null,
      });
    }
  }

  // Tiles: the data for a tile sits between the previous /goto anchor and
  // its own one, either as a carousel record or as a grid doc id marker.
  const tiles: { at: number; data: Embedded }[] = [];
  for (const r of records) {
    const data = tileTuple(r.json);
    if (data) tiles.push({ at: r.at, data });
  }
  const grid = gridData(html);
  const docIds = [...html.matchAll(/jsdata="XZxcdf;([^;"]+);/g)].map((m) => ({
    at: m.index,
    id: m[1],
  }));
  let prev = -1;
  for (const m of html.matchAll(/<a\b[^>]*href="(\/goto\?url=[^"]+)"/g)) {
    const goto = unesc(m[1]);
    const tile = lastBetween(tiles, prev, m.index);
    const doc = lastBetween(docIds, prev, m.index);
    const data = tile?.data ?? (doc ? grid.get(doc.id) : undefined);
    if (data && !map.has(goto)) map.set(goto, data);
    prev = m.index;
  }
  return map;
}

/** /goto anchors in the DOM (visual-match tiles and extra links). */
function anchorMatches(html: string, seen: Set<string>): LensMatch[] {
  const out: LensMatch[] = [];
  const re = /(<a\b[^>]*href="(\/goto\?url=[^"]+)"[^>]*>)([\s\S]*?)<\/a>/g;
  let webResult: LensMatch | null = null;
  for (const [, tag, href, body] of html.matchAll(re)) {
    const goto = unesc(href);
    if (seen.has(goto)) continue;
    seen.add(goto);
    const aria = /aria-label="([^"]*)"/.exec(tag)?.[1];
    const img = /<img\b[^>]*src="([^"]+)"/.exec(body)?.[1];
    // Classic "Web results" block: <a><h3>title</h3> … site … <cite>crumbs</cite></a>
    const h3 = /<h3\b[^>]*>([\s\S]*?)<\/h3>/.exec(body)?.[1];
    if (h3) {
      const site =
        /<span\b[^>]*class="[^"]*\bVuuXrf\b[^"]*"[^>]*>([\s\S]*?)<\/span>/
          .exec(body)?.[1];
      const cite = /<cite\b[^>]*>([\s\S]*?)<\/cite>/.exec(body)?.[1];
      webResult = {
        title: stripTags(h3),
        url: null,
        source: site ? stripTags(site) || null : null,
        snippet: cite ? stripTags(cite) || null : null,
        thumbnail: null, // the <img> here is only the favicon
        kind: "web",
        goto,
      };
      out.push(webResult);
      continue;
    }
    // …followed by a label-less thumbnail link to the same page.
    if (webResult && img && !aria && /aria-hidden="true"/.test(tag)) {
      webResult.thumbnail ??= unesc(img);
      webResult = null;
      continue;
    }
    // Text-only links such as "translate this page" may sit in between.
    if (img) webResult = null;
    const text = stripTags(body);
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
  const records = tqRecords(html);
  const matches = cardMatches(records);
  const seen = new Set(matches.map((m) => m.goto!).filter(Boolean));
  matches.push(...anchorMatches(html, seen));
  const embedded = embeddedByGoto(html, records);
  for (const m of matches) {
    const e = m.goto ? embedded.get(m.goto) : undefined;
    if (!e) continue;
    m.url = e.url;
    m.title ||= e.title ?? "";
    m.source ??= e.source ?? hostOf(e.url);
  }
  return { summary: summary(html), entities: entities(html), matches };
}

/**
 * Absolute, clickable form of a `LensMatch.goto` token. Opening it in a
 * browser (or passing it to `resolveGoto` a few minutes after the search)
 * leads to the destination page.
 */
export function gotoUrl(gotoPath: string): string {
  return /^https?:\/\//.test(gotoPath) ? gotoPath : GOTO_BASE + gotoPath;
}

/**
 * Resolve a /goto?url= link (path or absolute URL) to its destination via
 * the 302 Location. Returns null on failure, including while Google is
 * throttling lookups right after a search.
 */
export async function resolveGoto(
  gotoPath: string,
  timeoutMs = 15000,
): Promise<string | null> {
  try {
    const res = await fetch(gotoUrl(gotoPath), {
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

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/**
 * Fill `url` over HTTP for matches whose destination was not embedded in the
 * page. Google throttles /goto right after a search, so some may stay null.
 */
export async function resolveAll(
  matches: LensMatch[],
  concurrency = 6,
): Promise<void> {
  const unique = new Map<string, LensMatch[]>();
  for (const m of matches) {
    if (!m.goto || m.url) continue;
    const list = unique.get(m.goto) ?? [];
    list.push(m);
    unique.set(m.goto, list);
  }
  const entries = [...unique.entries()];
  for (let i = 0; i < entries.length; i += concurrency) {
    const urls = await Promise.all(
      entries.slice(i, i + concurrency).map(async ([g, ms]) => {
        const url = await resolveGoto(g);
        for (const m of ms) {
          m.url = url;
          if (url) m.source ??= hostOf(url);
        }
        return url;
      }),
    );
    // A fully failed batch means we are being throttled; more requests
    // would only be answered with "retry in N seconds" pages.
    if (urls.every((u) => !u)) break;
  }
}
