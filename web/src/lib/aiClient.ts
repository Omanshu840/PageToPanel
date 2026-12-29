import type { ArtStyle, ComicPageDirection, QualityMode } from "../types";
import { addLocalNeurons, getSettings } from "./db";

const WORKER_URL = (import.meta.env.VITE_WORKER_URL || "http://localhost:8787").replace(/\/$/, "");

export class QuotaExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuotaExceededError";
  }
}

async function buildHeaders(): Promise<Record<string, string>> {
  const settings = await getSettings();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (settings.byoAccountId && settings.byoApiToken) {
    headers["X-CF-Account-Id"] = settings.byoAccountId;
    headers["X-CF-Api-Token"] = settings.byoApiToken;
  }
  return headers;
}

export async function generatePageDirection(params: {
  pageNumber: number;
  text: string;
  storyBible: string;
  artStyle: ArtStyle;
  strictRetry?: boolean;
  signal?: AbortSignal;
}): Promise<{ direction: ComicPageDirection; neuronsUsed: number }> {
  const headers = await buildHeaders();
  const res = await fetch(`${WORKER_URL}/api/script`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      pageNumber: params.pageNumber,
      text: params.text,
      storyBible: params.storyBible,
      artStyle: params.artStyle,
      strictRetry: params.strictRetry,
    }),
    signal: params.signal,
  });

  if (res.status === 429) {
    throw new QuotaExceededError("Daily Cloudflare Workers AI free-tier quota reached.");
  }
  if (!res.ok) {
    throw new Error(`Script API failed (${res.status}): ${await res.text()}`);
  }

  const neuronsUsed = Number(res.headers.get("X-Neurons-Used") || 20);
  await addLocalNeurons(neuronsUsed);
  const direction = (await res.json()) as ComicPageDirection;

  if (!direction.page_prompt || typeof direction.page_prompt !== "string") {
    throw new Error("Invalid full-page comic prompt JSON returned");
  }

  return { direction, neuronsUsed };
}

export async function generateFullComicPageImage(params: {
  prompt: string;
  qualityMode: QualityMode;
  signal?: AbortSignal;
}): Promise<{ rawBlob: Blob; neuronsUsed: number }> {
  const headers = await buildHeaders();

  const res = await fetch(`${WORKER_URL}/api/page-image`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      prompt: params.prompt,
      width: 768,
      height: 1024,
      qualityMode: params.qualityMode,
    }),
    signal: params.signal,
  });

  if (res.status === 429) {
    throw new QuotaExceededError("Daily Cloudflare Workers AI free-tier quota reached.");
  }
  if (!res.ok) {
    throw new Error(`Image API failed (${res.status}): ${await res.text()}`);
  }

  const neuronsUsed = Number(res.headers.get("X-Neurons-Used") || 75);
  await addLocalNeurons(neuronsUsed);
  const rawBlob = await res.blob();
  return { rawBlob, neuronsUsed };
}