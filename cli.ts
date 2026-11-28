import { gotoUrl, search } from "./mod.ts";
import type { Backend, Mode } from "./src/types.ts";

const USAGE = `glens — Google Lens reverse image search

Usage:
  deno task glens <image-file | image-url> [options]

Options:
  --json              Emit JSON result
  --backend <b>       auto | browser | req   (default: auto)
  --mode <m>          all | exact            (default: all; exact = udm=48)
  --lang <code>       Interface language     (default: ja)
  --max <n>           Cap number of matches
  --no-resolve        Skip /goto lookups for URLs missing from the page
  --headless          Run Chrome headless (often blocked by Google)
  --timeout <ms>      Render wait timeout    (default: 30000)
  -v, --verbose       Progress logs to stderr
  -h, --help          Show this help
`;

function fail(msg: string): never {
  console.error(`error: ${msg}\n`);
  console.error(USAGE);
  Deno.exit(2);
}

async function main(): Promise<number> {
  const args = [...Deno.args];
  let image: string | null = null;
  let json = false, verbose = false, resolve = true, headless = false;
  let backend: Backend = "auto", mode: Mode = "all", lang = "ja";
  let max: number | undefined, timeout = 30000;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const next = () => args[++i] ?? fail(`missing value for ${a}`);
    switch (a) {
      case "-h":
      case "--help":
        console.log(USAGE);
        return 0;
      case "--json":
        json = true;
        break;
      case "-v":
      case "--verbose":
        verbose = true;
        break;
      case "--no-resolve":
        resolve = false;
        break;
      case "--headless":
        headless = true;
        break;
      case "--backend":
        backend = next() as Backend;
        break;
      case "--mode":
        mode = next() as Mode;
        break;
      case "--lang":
        lang = next();
        break;
      case "--max":
        max = Number(next());
        break;
      case "--timeout":
        timeout = Number(next());
        break;
      default:
        if (a.startsWith("--")) fail(`unknown option: ${a}`);
        if (image) fail(`unexpected extra argument: ${a}`);
        image = a;
    }
  }
  if (!image) fail("no image given");
  if (
    !/^(https?:\/\/)/.test(image) &&
    !(await Deno.stat(image).then(() => true, () => false))
  ) {
    fail(`file not found: ${image}`);
  }

  const res = await search(image, {
    backend,
    mode,
    lang,
    maxMatches: max,
    timeoutMs: timeout,
    resolveUrls: resolve,
    headless,
    onLog: verbose ? (m) => console.error(`· ${m}`) : undefined,
  });

  if (json) {
    console.log(JSON.stringify(res, null, 2));
    return res.matches.length ? 0 : 1;
  }

  if (res.summary) console.log(`summary: ${res.summary}\n`);
  if (res.entities.length) {
    console.log(`entities: ${res.entities.map((e) => e.name).join(", ")}\n`);
  }
  console.log(`${res.matches.length} matches`);
  for (const m of res.matches) {
    const src = m.source ? `  [${m.source}]` : "";
    const title = m.title ? ` ${m.title.slice(0, 90)}` : "";
    console.log(`- (${m.kind})${src}${title}`);
    if (m.url) console.log(`    ${m.url}`);
    else if (m.goto) console.log(`    (via Google) ${gotoUrl(m.goto)}`);
    if (m.thumbnail) console.log(`    thumb: ${m.thumbnail.slice(0, 100)}`);
  }
  console.log(`\nresults page: ${res.resultsUrl.slice(0, 120)}…`);
  return res.matches.length ? 0 : 1;
}

Deno.exit(
  await main().catch((e) => {
    console.error(`error: ${e instanceof Error ? e.message : e}`);
    return 1;
  }),
);
