import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  gotoUrl,
  hasResults,
  isBlockedPage,
  parseResultsHtml,
} from "./parse.ts";

const CARD =
  `<!--TgQPHd|||[[&quot;uuid-1&quot;,[&quot;ページタイトル&quot;,&quot;スニペット&quot;,&quot;https://encrypted-tbn0.gstatic.com/faviconV2?x&quot;,&quot;https://example.com&quot;,[&quot;Example&quot;],&quot;/goto?url=CAESAAA&quot;,null,0,&quot;3&quot;,null,[57],[&quot;https://encrypted-tbn0.gstatic.com/images?q=tbn:ABC&quot;,&quot;&quot;,[null,2],null,null,100,80,&quot;id&quot;]]]]-->`;

const ANCHOR =
  `<a class="x" aria-label="結果タイトル. 新しいタブが開きます。" href="/goto?url=CAESBBB"><img src="data:image/png;base64,AAA"></a>`;

const PAGE =
  `<html><body>${CARD}${ANCHOR}<a href="/search?sca_esv=z&amp;q=Camponotus+japonicus&amp;kgmid=/m/0kn18pq"><span class="I9S4yc">Camponotus japonicus</span></a><span><strong class="rQesXe">要約テキスト</strong>の続きです</span></body></html>`;

Deno.test("hasResults distinguishes payloads from shells", () => {
  assert(hasResults(PAGE));
  assert(
    !hasResults(`<html><script>c.data.startsWith("TgQPHd")</script></html>`),
  );
  assert(isBlockedPage("<html><title>Google Search</title></html>"));
});

Deno.test("parseResultsHtml extracts cards, anchors, entities, summary", () => {
  const p = parseResultsHtml(PAGE);
  assertEquals(p.summary, "要約テキストの続きです");
  assertEquals(p.entities, [{
    name: "Camponotus japonicus",
    query: "Camponotus japonicus",
    kgmid: "/m/0kn18pq",
  }]);
  assertEquals(p.matches.length, 2);
  const card = p.matches[0];
  assertEquals(card.kind, "web");
  assertEquals(card.title, "ページタイトル");
  assertEquals(card.source, "Example");
  assertEquals(
    card.thumbnail,
    "https://encrypted-tbn0.gstatic.com/images?q=tbn:ABC",
  );
  assertEquals(card.goto, "/goto?url=CAESAAA");
  const tile = p.matches[1];
  assertEquals(tile.kind, "image");
  assertEquals(tile.title, "結果タイトル");
});

const q = (s: string) => s.replace(/"/g, "&quot;");

Deno.test("anchor labels stay with their own anchor after a skipped duplicate", () => {
  // The card's goto appears again as a labelled anchor (skipped as a
  // duplicate); the following unlabelled tile must not inherit that label.
  const dupe =
    `<a aria-label="Example" href="/goto?url=CAESAAA"><span>Example</span></a>`;
  const tile =
    `<a href="/goto?url=CAESCCC"><img src="data:image/png;base64,AAA"><span>タイル文言</span></a>`;
  const p = parseResultsHtml(`<html>${CARD}${dupe}${tile}</html>`);
  assertEquals(p.matches.length, 2);
  assertEquals(p.matches[1].goto, "/goto?url=CAESCCC");
  assertEquals(p.matches[1].title, "タイル文言");
});

Deno.test("destination URLs embedded in the page are attached to matches", () => {
  const direct = `<!--TgQPHd|||${
    q(`[["uuid-1",null,null,0,"https://encrypted-tbn0.gstatic.com/faviconV2?x","Example",3,"https://example.com/page?a=1",null]]`)
  }-->`;
  const tileRec = `<!--TgQPHd|||${
    q(`[[["img1",0,["img1","doc1","https://encrypted-tbn0.gstatic.com/images?q\\u003dtbn:T",10,20,"https://tile.example/i.jpg",100,200,"https://tile.example/post","Tile title",null,"tile.example"]],"",1]]`)
  }-->`;
  const tile =
    `<a href="/goto?url=CAESTILE"><img src="data:image/png;base64,AAA"></a>`;
  const gridTile =
    `<div jsdata="XZxcdf;DOCID_grid1;x"><img src="data:image/png;base64,BBB"></div><a href="/goto?url=CAESGRID"><div>Site</div></a>`;
  const unknown = `<a href="/goto?url=CAESNONE"><span>埋め込み無し</span></a>`;
  const script =
    `<script>var d={"k1":[0,"DOCID_grid1",["https://encrypted-tbn0.gstatic.com/images?q\\u003dtbn:G",1,2],["https://grid.example/i.jpg",3,4],null,0,{"22":0,"2003":[null,"ref","https://grid.example/?p\\u003d7","Grid [title]",null,null,null,null,null,null,null,null,"Grid Site",null,null,null,null,"grid.example"]}]};</script>`;
  const p = parseResultsHtml(
    `<html>${direct}${CARD}${tileRec}${tile}${gridTile}${unknown}${script}</html>`,
  );
  const by = (g: string) => p.matches.find((m) => m.goto === g)!;
  assertEquals(by("/goto?url=CAESAAA").url, "https://example.com/page?a=1");
  assertEquals(by("/goto?url=CAESTILE").url, "https://tile.example/post");
  assertEquals(by("/goto?url=CAESTILE").title, "Tile title");
  assertEquals(by("/goto?url=CAESTILE").source, "tile.example");
  assertEquals(by("/goto?url=CAESGRID").url, "https://grid.example/?p=7");
  assertEquals(by("/goto?url=CAESGRID").source, "Grid Site");
  assertEquals(by("/goto?url=CAESNONE").url, null);
});

Deno.test("classic web result blocks become one web match with a thumbnail", () => {
  const result =
    `<a class="zReHs" href="/goto?url=CAESWEB"><h3>結果の見出し</h3><br><div><img src="data:image/png;base64,FAVICON"><span class="VuuXrf">Example&nbsp;·&nbsp;jp</span><cite>https://example.jp<span> › a › b</span></cite></div></a>` +
    `<a aria-hidden="true" tabindex="-1" href="/goto?url=CAESWEBTHUMB"><img src="data:image/jpeg;base64,THUMB"></a>`;
  const p = parseResultsHtml(`<html>${result}</html>`);
  assertEquals(p.matches.length, 1);
  const m = p.matches[0];
  assertEquals(m.kind, "web");
  assertEquals(m.title, "結果の見出し");
  assertEquals(m.source, "Example · jp");
  assertEquals(m.snippet, "https://example.jp › a › b");
  assertEquals(m.thumbnail, "data:image/jpeg;base64,THUMB");
});

Deno.test("gotoUrl makes a goto token absolute and leaves URLs alone", () => {
  const abs = "https://www.google.com/goto?url=CAESAAA";
  assertEquals(gotoUrl("/goto?url=CAESAAA"), abs);
  assertEquals(gotoUrl(abs), abs);
});

Deno.test("parseResultsHtml throws on challenge shell", () => {
  assertThrows(() => parseResultsHtml("<html>window.sgs</html>"));
});
