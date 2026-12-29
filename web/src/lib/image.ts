export async function compressToWebP(
  rawBlob: Blob,
  maxWidth = 768,
  quality = 0.75
): Promise<{ blob: Blob; width: number; height: number }> {
  const bitmap = await createImageBitmap(rawBlob);
  const scale = bitmap.width > maxWidth ? maxWidth / bitmap.width : 1;
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    return { blob: rawBlob, width, height };
  }

  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const webpBlob = await new Promise<Blob>((resolve) => {
    canvas.toBlob(
      (b) => resolve(b || rawBlob),
      "image/webp",
      quality
    );
  });

  return { blob: webpBlob, width, height };
}