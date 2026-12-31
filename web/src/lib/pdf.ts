import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface ParsedPdfBook {
  fileHash: string;
  title: string;
  totalPages: number;
  pagesText: string[];
}

async function computeFileHash(file: File): Promise<string> {
  const slice = await file.slice(0, 65536).arrayBuffer();
  const meta = new TextEncoder().encode(`${file.name}:${file.size}`);
  const combined = new Uint8Array(slice.byteLength + meta.byteLength);
  combined.set(new Uint8Array(slice), 0);
  combined.set(meta, slice.byteLength);
  const digest = await crypto.subtle.digest("SHA-256", combined);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
}

export async function parsePdfFile(
  file: File,
  onProgress?: (current: number, total: number) => void
): Promise<ParsedPdfBook> {
  const [fileHash, arrayBuffer] = await Promise.all([
    computeFileHash(file),
    file.arrayBuffer(),
  ]);

  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
  const pdf = await loadingTask.promise;
  const totalPages = pdf.numPages;

  let title = file.name.replace(/\.pdf$/i, "");
  try {
    const metadata = await pdf.getMetadata();
    const infoTitle = (metadata?.info as Record<string, unknown>)?.Title;
    if (typeof infoTitle === "string" && infoTitle.trim().length > 2) {
      title = infoTitle.trim();
    }
  } catch {
    // Fallback to filename
  }

  const pagesText: string[] = [];
  for (let i = 1; i <= totalPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    let text = "", lastY: number | null = null, lineGap = 0;
    const left = Math.min(...content.items.map((it) => ("str" in it && it.str.trim() ? it.transform[4] : Infinity)));
    for (const it of content.items) {
      if (!("str" in it) || !it.str.trim()) continue;
      const x = it.transform[4], y = it.transform[5], h = it.height || 10;
      if (lastY !== null && Math.abs(lastY - y) > h * 0.5) {
        const gap = Math.abs(lastY - y);
        const newPara = (lineGap && gap > lineGap * 1.4) || x - left > h;
        text = text.trimEnd() + (newPara ? "\n\n" : " ");
        if (!lineGap || gap < lineGap) lineGap = gap;
      } else if (text && !text.endsWith(" ")) text += " ";
      text += it.str;
      lastY = y;
    }
    text = text.replace(/[ \t]+/g, " ").trim();
    pagesText.push(text);
    onProgress?.(i, totalPages);
  }

  return { fileHash, title, totalPages, pagesText };
}