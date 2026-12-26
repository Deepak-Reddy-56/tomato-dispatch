import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { convertMenuPhoto, MAX_UPLOAD_BYTES, MAX_WEBP_BYTES } from "../src/modules/restaurants/photoEncoding.js";
const create = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "#c05235" } });
test("JPEG and PNG uploads are resized, stripped of metadata, and encoded as bounded WebP", async () => {
  const jpeg = await create(1600, 1200).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const png = await create(640, 480).png().toBuffer();
  for (const [input, type] of [[jpeg,"image/jpeg"],[png,"image/png"]] as const) {
    const output = await convertMenuPhoto(input, type);
    const metadata = await sharp(output).metadata();
    assert.equal(metadata.format, "webp");
    assert.ok(metadata.width! <= 1024 && metadata.height! <= 1024);
    assert.ok(output.length <= MAX_WEBP_BYTES);
    assert.equal(metadata.exif, undefined);
  }
});
test("rejects spoofed, non-image, oversized and decompression-bomb inputs", async () => {
  const png = await create(20,20).png().toBuffer();
  const huge = await create(4000,4000).png().toBuffer();
  for (const [input, type] of [[png,"image/jpeg"],[Buffer.from("<svg/>"),"image/svg+xml"],[Buffer.from("fake"),"image/png"],[Buffer.alloc(MAX_UPLOAD_BYTES + 1),"image/png"],[huge,"image/png"]] as const)
    await assert.rejects(convertMenuPhoto(input,type), { code:"INVALID_PHOTO" });
});
