// Builds the small logo copies that pages draw at icon size, from the
// full-size originals, which stay in place for pages that show them large.
//
//   proleague/logos/<team>.png -> proleague/logos/small/<team>.png
//     96 px on the short side: 2x the 44 px homepage standings logo, which
//     covers its square with object-fit: cover. A 256-colour palette keeps
//     these flat logos within about 1 dB PSNR of a lossless copy; lossy WebP
//     visibly softens their edges.
//   logos/golf.png -> logos/golf-small.png
//     128 px: the favicon and the 34 to 40 px topbar home icon at up to 3x.
//
// Run `node scripts/build-small-logos.mjs` after adding or replacing a team
// logo; scripts/small-logos.test.mjs fails while a copy is missing.
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEAM_LOGOS = join(ROOT, "proleague/logos");
export const TEAM_LOGO_SMALL_SIZE = 96;
export const GOLF_SMALL_SIZE = 128;

export function teamLogoOriginals(){
  return readdirSync(TEAM_LOGOS).filter((name) => /^[a-z0-9-]+\.png$/.test(name)).sort();
}

async function build(){
  for(const file of teamLogoOriginals()){
    const out = join(TEAM_LOGOS, "small", file);
    await sharp(join(TEAM_LOGOS, file))
      .resize({ width:TEAM_LOGO_SMALL_SIZE, height:TEAM_LOGO_SMALL_SIZE, fit:"outside", kernel:"lanczos3" })
      .png({ palette:true, quality:100, effort:10, compressionLevel:9 })
      .toFile(out);
    console.log(`proleague/logos/small/${file}`);
  }
  await sharp(join(ROOT, "logos/golf.png"))
    .resize({ width:GOLF_SMALL_SIZE, height:GOLF_SMALL_SIZE, kernel:"lanczos3" })
    .png({ compressionLevel:9 })
    .toFile(join(ROOT, "logos/golf-small.png"));
  console.log("logos/golf-small.png");
}

if(process.argv[1] === fileURLToPath(import.meta.url)) await build();
