/**
 * CJK normalization for PDF text extraction.
 *
 * When Chrome / Skia prints a PDF, if the font cmap points a radical compatibility character and a Han character to the same glyph, ToUnicode writes the radical
 * (text -> U+2F42, yellow -> U+2EE9). The picture is right, but the text read by copy, find, citation and the model is wrong. Here the
 * radicals are mapped back to the equivalent Han characters: Kangxi radicals by NFKC; radical supplement by Unicode EquivalentUnifiedIdeograph.txt (16.0),
 * taking only entries whose equivalent is in the BMP, so a replacement is one UTF-16 unit before and after. No whole-text NFKC: it would turn fullwidth punctuation into halfwidth.
 */

/** Radical supplement (U+2E80-2EFF) -> equivalent Han characters, arranged pair by pair. */
const SUPPLEMENT =
  "⺁厂⺂乛⺃乚⺄乙⺅亻⺆冂⺈刀⺉刂⺊卜⺋㔾⺌小⺍小⺎兀⺏尣⺐尢⺒巳⺓幺⺔彑⺖忄⺗心" +
  "⺘扌⺙攵⺛旡⺜日⺝月⺞歺⺟母⺠民⺡氵⺢氺⺣灬⺤爫⺥爫⺦丬⺧牛⺨犭⺩王⺫目⺬示⺭礻" +
  "⺯糹⺰纟⺱罓⺲罒⺳㓁⺴冗⺶羊⺹耂⺺肀⺻聿⺼肉⺾艹⺿艹⻀艹⻁虎⻂衤⻃覀⻄西⻅见⻆角" +
  "⻈讠⻉贝⻋车⻌辶⻍辶⻎辶⻏邑⻐钅⻑長⻒镸⻓长⻔门⻖阝⻗雨⻘青⻙韦⻚页⻛风⻜飞⻝食" +
  "⻟飠⻠饣⻢马⻣骨⻤鬼⻥鱼⻦鸟⻧卤⻨麦⻩黄⻪黾⻫斉⻬齐⻭歯⻮齿⻯竜⻰龙⻱龜⻲亀⻳龟";

const KANGXI_FIRST = 0x2f00;
const KANGXI_LAST = 0x2fd5;
const RADICALS = /[⺀-⻿⼀-⿕]/g;

const EQUIVALENT = new Map<string, string>();
for (let i = 0; i < SUPPLEMENT.length; i += 2) EQUIVALENT.set(SUPPLEMENT[i], SUPPLEMENT[i + 1]);
for (let code = KANGXI_FIRST; code <= KANGXI_LAST; code++) {
  const radical = String.fromCharCode(code);
  EQUIVALENT.set(radical, radical.normalize("NFKC"));
}

/** Replace CJK radical code points with the ideographs they stand for; other text is unchanged. */
export function normalizeCjkCompat(text: string): string {
  return text.replace(RADICALS, (radical) => EQUIVALENT.get(radical) ?? radical);
}
