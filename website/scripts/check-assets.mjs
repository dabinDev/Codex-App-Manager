import { readFileSync, statSync } from "node:fs";
import { create } from "fontkit";
import { DICTS, displayStrings, renderPage } from "../site/render.mjs";

const asset = (file) => new URL(`../public${file}`, import.meta.url);
const chars = [...new Set(Object.values(DICTS).flatMap(displayStrings).join("").replaceAll("<br>", ""))];
const cjk = chars.filter((ch) => ch.codePointAt(0) > 0x2e7f);
const latin = chars.filter((ch) => ch.codePointAt(0) <= 0x2e7f);
for (const [file, required] of [["shs-bold.woff2", cjk], ["shs-heavy.woff2", cjk], ["mona-sans.woff2", latin]]) {
  const font = create(readFileSync(asset(`/fonts/${file}`)));
  const missing = required.filter((ch) => !font.hasGlyphForCodePoint(ch.codePointAt(0)));
  if (missing.length) {
    throw new Error(`${file} lacks ${missing.join("")}. Run npm run fonts in website with the source fonts.`);
  }
}

const images = new Set();
for (const page of [...Object.keys(DICTS), "404", "terms"]) {
  const html = renderPage("<!--app-head--><!--app-body-->", page);
  for (const file of html.match(/\/img\/[\w./-]+\.(?:avif|webp|png|svg|jpe?g)\b/g) ?? []) images.add(file);
}
for (const file of images) {
  const entry = statSync(asset(file), { throwIfNoEntry: false });
  if (!entry?.isFile() || !entry.size) throw new Error(`Missing image: public${file}. Run npm run images in website with the raw assets.`);
}
console.log(`Checked ${cjk.length} CJK and ${latin.length} Latin display characters and ${images.size} rendered image paths.`);
