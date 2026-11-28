import { defaultProfileDir, saveJar } from "./session.ts";
import { imageSize } from "./imgdim.ts";
import { hasResults } from "./parse.ts";
import { LensBlockedError, type SearchOptions } from "./types.ts";

type Ctx = Awaited<ReturnType<typeof launch>>;
type Page = Awaited<ReturnType<Ctx["newPage"]>>;

async function launch(opts: SearchOptions) {
  const { chromium } = await import("playwright-core");
  const profileDir = opts.profileDir ?? defaultProfileDir();
  const launchOpts = {
    headless: opts.headless ?? false,
    args: [
      "--disable-blink-features=AutomationControlled",
      "--window-size=1280,900",
    ],
    locale: opts.lang ?? "ja",
    ignoreDefaultArgs: ["--enable-automation"],
  };
  try {
    return await chromium.launchPersistentContext(profileDir, {
      ...launchOpts,
      channel: "chrome",
    });
  } catch {
    const exe = opts.chromePath ??
      "C:/Program Files/Google/Chrome/Application/chrome.exe";
    return await chromium.launchPersistentContext(profileDir, {
      ...launchOpts,
      executablePath: exe,
    });
  }
}

function uploadByUrl(imageUrl: string, lang: string): string {
  const q = new URLSearchParams({
    url: imageUrl,
    ep: "gsbubu",
    st: String(Date.now()),
    hl: lang,
  });
  return `https://lens.google.com/v3/upload?${q}`;
}

async function uploadFile(
  page: Page,
  path: string,
  lang: string,
): Promise<void> {
  const buf = await Deno.readFile(path);
  const dim = imageSize(buf);
  const st = Date.now();
  const action = `https://lens.google.com/v3/upload?stcs=${st}&hl=${lang}`;
  await page.setContent(
    `<form id="f" method="post" enctype="multipart/form-data" action="${action}">
    <input type="file" name="encoded_image">
    <input type="hidden" name="processed_image_dimensions" value="${
      dim ? `${dim.w},${dim.h}` : ""
    }">
  </form>`,
  );
  await page.setInputFiles('input[name="encoded_image"]', path);
  await Promise.all([
    page.waitForURL(/google\.[^/]+\/search\?/, {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    }).catch(() => null),
    page.evaluate(() =>
      (document.getElementById("f") as HTMLFormElement).submit()
    ),
  ]);
}

async function waitForResults(page: Page, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  await page.waitForLoadState("domcontentloaded", { timeout: 60000 }).catch(
    () => null,
  );
  while (Date.now() < deadline) {
    const html = await page.content();
    if (hasResults(html)) {
      await page.waitForTimeout(1500); // settle: lazy sections keep arriving
      return await page.content();
    }
    await page.waitForTimeout(700);
  }
  throw new LensBlockedError("Timed out waiting for Lens results to render");
}

function setUdm(url: string, udm: number): string {
  const u = new URL(url);
  u.searchParams.set("udm", String(udm));
  return u.toString();
}

/** Run the whole Lens flow inside a real Chrome profile. Returns rendered HTML. */
export async function searchViaBrowser(
  image: string,
  opts: SearchOptions,
): Promise<{ html: string; resultsUrl: string }> {
  const log = opts.onLog ?? (() => {});
  const ctx = await launch(opts);
  try {
    const page = ctx.pages()[0] ?? await ctx.newPage();
    const lang = opts.lang ?? "ja";
    log("uploading image to lens.google.com …");
    if (/^https?:\/\//.test(image)) {
      await page.goto(uploadByUrl(image, lang), {
        waitUntil: "domcontentloaded",
        timeout: 60000,
      });
    } else {
      await uploadFile(page, image, lang);
    }
    log("waiting for results …");
    let html = await waitForResults(page, opts.timeoutMs ?? 30000);
    if ((opts.mode ?? "all") === "exact") {
      log("switching to exact-match tab (udm=48) …");
      await page.goto(setUdm(page.url(), 48), {
        waitUntil: "domcontentloaded",
        timeout: 60000,
      });
      html = await waitForResults(page, opts.timeoutMs ?? 30000);
    }
    const cookies = await ctx.cookies("https://www.google.com");
    await saveJar(
      cookies.map((c) => ({
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path,
        expires: c.expires,
      })),
      await page.evaluate(() => navigator.userAgent).catch(() => "Mozilla/5.0"),
    );
    return { html, resultsUrl: page.url() };
  } finally {
    await ctx.close();
  }
}
