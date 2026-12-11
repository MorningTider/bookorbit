import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const directory = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(directory, "../../..");
const require = createRequire(path.join(root, "server/package.json"));
const sharp = require("sharp");
const svg = await fs.readFile(path.join(directory, "booklibrary-icon.svg"));
if (process.argv.includes("--spk-icons")) {
  for (const [file, size] of [
    ["PACKAGE_ICON.PNG", 64],
    ["PACKAGE_ICON_256.PNG", 256],
  ])
    await sharp(svg)
      .resize(size, size)
      .png()
      .toFile(path.join(directory, "spk", file));
  await fs.writeFile(path.join(directory, "spk/package-icon.svg"), svg);
  process.exit(0);
}
for (const [file, size] of [
  ["pwa-64x64.png", 64],
  ["pwa-192x192.png", 192],
  ["pwa-512x512.png", 512],
  ["maskable-icon-512x512.png", 512],
  ["apple-touch-icon-180x180.png", 180],
]) {
  await sharp(svg)
    .resize(size, size)
    .png()
    .toFile(path.join(root, "client/public", file));
}
await fs.writeFile(path.join(root, "client/public/pwa-icon-source.svg"), svg);
await fs.writeFile(path.join(root, "client/src/assets/logo.svg"), svg);
const png = await sharp(svg).resize(32, 32).png().toBuffer();
const header = Buffer.alloc(22);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(1, 4);
header[6] = 32;
header[7] = 32;
header.writeUInt16LE(1, 10);
header.writeUInt16LE(32, 12);
header.writeUInt32LE(png.length, 14);
header.writeUInt32LE(22, 18);
await fs.writeFile(path.join(root, "client/public/favicon.ico"), Buffer.concat([header, png]));
