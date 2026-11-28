import { loadJar } from "./session.ts";
import { imageMime, imageSize } from "./imgdim.ts";
import { assertNotBlocked } from "./parse.ts";
import { LensBlockedError, type SearchOptions } from "./types.ts";

function chromeHeaders(ua: string, cookie: string): Headers {
  const h = new Headers();
  h.set("User-Agent", ua);
  if (cookie) h.set("Cookie", cookie);
  h.set(
    "Accept",
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  );
  h.set("Accept-Language", "ja,en-US;q=0.9,en;q=0.8");
  // Keep client hints consistent with the jar's User-Agent.
  const major = /Chrome\/(\d+)/.exec(ua)?.[1];
  if (major) {
    h.set(
      "sec-ch-ua",
      `"Chromium";v="${major}", "Google Chrome";v="${major}", "Not.A/Brand";v="24"`,
    );
    h.set("sec-ch-ua-mobile", "?0");
    h.set("sec-ch-ua-platform", '"Windows"');
  }
  h.set("Upgrade-Insecure-Requests", "1");
  return h;
}

/**
 * Pure-HTTP attempt: upload + fetch results with the cookie jar minted by the
 * browser backend. Throws LensBlockedError when Google serves the SG shell.
 */
export async function searchViaHttp(
  image: string,
  opts: SearchOptions,
): Promise<{ html: string; resultsUrl: string }> {
  const jar = await loadJar();
  if (!jar) {
    throw new LensBlockedError(
      "No session jar — run once with the browser backend",
    );
  }
  const cookie = jar.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  const headers = chromeHeaders(jar.userAgent || "Mozilla/5.0", cookie);
  const lang = opts.lang ?? "ja";

  let res: Response;
  if (/^https?:\/\//.test(image)) {
    const q = new URLSearchParams({
      url: image,
      ep: "gsbubu",
      st: String(Date.now()),
      hl: lang,
    });
    res = await fetch(`https://lens.google.com/v3/upload?${q}`, {
      headers,
      redirect: "manual",
    });
  } else {
    const buf = await Deno.readFile(image);
    const dim = imageSize(buf);
    const fd = new FormData();
    // The part must carry an image MIME type: without one Google redirects to
    // a results shell that never contains matches.
    fd.set(
      "encoded_image",
      new Blob([buf], { type: imageMime(buf) ?? "image/jpeg" }),
      image.split(/[\\/]/).pop() ?? "image",
    );
    if (dim) fd.set("processed_image_dimensions", `${dim.w},${dim.h}`);
    const q = new URLSearchParams({ stcs: String(Date.now()), hl: lang });
    res = await fetch(`https://lens.google.com/v3/upload?${q}`, {
      method: "POST",
      headers,
      body: fd,
      redirect: "manual",
    });
  }
  const loc = res.headers.get("location");
  await res.body?.cancel();
  if (!loc) {
    throw new LensBlockedError(`Unexpected upload response (${res.status})`);
  }
  const resultsUrl = loc.startsWith("http")
    ? loc
    : `https://lens.google.com${loc}`;
  const page = await fetch(resultsUrl, { headers, redirect: "manual" });
  const html = await page.text();
  assertNotBlocked(html);
  return { html, resultsUrl };
}
