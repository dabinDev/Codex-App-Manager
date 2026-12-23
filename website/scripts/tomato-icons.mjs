// Run from the repo root with both the desktop and website tools installed:
// node website/scripts/tomato-icons.mjs
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import sharp from "sharp";

const root = resolve(import.meta.dirname, "../..");
const icons = join(root, "src-tauri/icons/tomato");
const installer = join(root, "src-tauri/installer/tomato");
const source = join(root, "assets/tomato-logo.svg");
const work = await mkdtemp(join(tmpdir(), "tomato-icons-"));

// Tauri serializes the ICNS records in hash-map iteration order.
function canonicalIcns(bytes) {
  const records = [];
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset + 4);
    if (length < 8 || offset + length > bytes.length) throw new Error("Invalid ICNS record");
    records.push(bytes.subarray(offset, offset + length));
    offset += length;
  }
  return Buffer.concat([bytes.subarray(0, 8), ...records.sort(Buffer.compare)]);
}

// NSIS uses uncompressed bottom-up 24-bit bitmaps with DWORD-aligned rows.
async function writeBitmap(name, canvas, width, height, size, left, top) {
  const mark = await sharp(source).resize(size, size).png().toBuffer();
  const rgb = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${canvas}</svg>`))
    .composite([{ input: mark, left, top }]).removeAlpha().raw().toBuffer();
  const stride = (3 * width + 3) & ~3;
  const bmp = Buffer.alloc(54 + stride * height);
  bmp.write("BM");
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeUInt32LE(width, 18);
  bmp.writeUInt32LE(height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(stride * height, 34);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 3;
      const dst = 54 + (height - 1 - y) * stride + x * 3;
      bmp[dst] = rgb[src + 2];
      bmp[dst + 1] = rgb[src + 1];
      bmp[dst + 2] = rgb[src];
    }
  }
  await writeFile(join(installer, name), bmp);
}

try {
  await mkdir(icons, { recursive: true });
  await mkdir(installer, { recursive: true });
  execFileSync(process.execPath, [
    join(root, "node_modules/@tauri-apps/cli/tauri.js"), "icon", source, "-o", work,
  ], { cwd: root });
  for (const file of ["32x32.png", "128x128.png", "128x128@2x.png", "icon.ico"]) {
    await copyFile(join(work, file), join(icons, file));
  }
  await writeFile(join(icons, "icon.icns"), canonicalIcns(await readFile(join(work, "icon.icns"))));
  await copyFile(join(work, "icon.png"), join(root, "src/app/assets/tomato-logo.png"));
  await writeBitmap("header.bmp", '<rect width="300" height="114" fill="#fff"/>', 300, 114, 82, 24, 16);
  await writeBitmap("sidebar.bmp", `
    <defs>
      <linearGradient id="pine" x2=".5" y2="1">
        <stop stop-color="#144e42"/><stop offset="1" stop-color="#062e29"/>
      </linearGradient>
      <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse">
        <circle cx="8" cy="8" r="1.5" fill="#92c3a8" opacity=".3"/>
      </pattern>
    </defs>
    <rect width="328" height="628" fill="url(#pine)"/>
    <rect width="328" height="628" fill="url(#grid)"/>
    <g fill="none" stroke="#aed8be" stroke-width="1.5" opacity=".35">
      <circle cx="164" cy="283" r="164"/>
      <circle cx="164" cy="283" r="222"/>
      <circle cx="164" cy="283" r="284"/>
    </g>
    <circle cx="164" cy="283" r="115" fill="#f3f7ea"/>
    <circle cx="296" cy="106" r="9" fill="#f6bc64"/>
    <circle cx="50" cy="401" r="7" fill="#fb7053"/>
  `, 328, 628, 184, 72, 191);
} finally {
  await rm(work, { recursive: true, force: true });
}
