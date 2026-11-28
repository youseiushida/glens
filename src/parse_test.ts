import { assert, assertEquals, assertThrows } from "@std/assert";
import { hasResults, isBlockedPage, parseResultsHtml } from "./parse.ts";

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

Deno.test("parseResultsHtml throws on challenge shell", () => {
  assertThrows(() => parseResultsHtml("<html>window.sgs</html>"));
});
