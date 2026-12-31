import type { Block, BlockType } from "../types";
import { addLocalNeurons, db, getSettings } from "./db";

import { supabase, syncBookToCloud } from "./supabase";

class QuotaExceededError extends Error {}
const URL_ = (import.meta.env.VITE_WORKER_URL || "http://localhost:8787").replace(/\/$/, "");
const TYPES: BlockType[] = ["heading", "dialogue", "thought", "scene", "character", "narration"];

const QUOTE = /[“"][^”"]*(?:[”"]|$)\s*|(?<![\p{L}\p{N}])[‘'](?=\S)(?:[^’']|[’'](?=\p{L}))*[’'](?!\p{L})\s*/gu;
const sentences = (s: string): string[] => s.match(/.+?(?:[.!?…]+(?=\s)\s*|$)/gs) ?? [];

/** Cuts text at paragraphs, quotes and sentence ends. units.join("") equals the input. */
export function splitUnits(text: string): string[] {
  const out: string[] = [];
  for (const para of text.split(/(?<=\n\n)/)) {
    let last = 0;
    for (const m of para.matchAll(QUOTE)) {
      out.push(...sentences(para.slice(last, m.index)), m[0]);
      last = m.index + m[0].length;
    }
    out.push(...sentences(para.slice(last)));
  }
  return out;
}

/** Formatted pages are kept in comic_pages.transcript_json, so no migration is needed. */
async function cloudPage(bookId: string, n: number, id: string, save?: Block[]) {
  const book = await db.books.get(bookId);
  if (!supabase || !book) return;
  try {
    const user = (await supabase.auth.getSession()).data.session?.user;
    if (!user) return;
    const cloudId = book.cloudId || (await syncBookToCloud(book));
    if (!cloudId) return;
    if (save) {
      await supabase.from("comic_pages").upsert(
        { book_id: cloudId, user_id: user.id, page_number: n, status: "ready", transcript_json: { v: 2, blocks: save } },
        { onConflict: "book_id,page_number" },
      );
      return;
    }
    const { data } = await supabase.from("comic_pages").select("transcript_json")
      .eq("book_id", cloudId).eq("page_number", n).maybeSingle();
    const saved = data?.transcript_json as { v?: number; blocks?: Block[] } | null;
    if (saved?.v !== 2 || !saved.blocks) return;
    const rawText = saved.blocks.map((b) => b.text).join("");
    const rec = await db.pages.get(id);
    if (rec?.rawText && rec.rawText !== rawText) return; // text was re-extracted since
    await db.pages.put({ retryCount: 0, ...rec, id, bookId, pageNumber: n, rawText, blocks: saved.blocks, status: "ready" });
  } catch { /* offline: carry on locally */ }
}

const running = new Map<string, Promise<void>>();

export function formatPage(bookId: string, page: number): Promise<void> {
  const id = `${bookId}:${page}`;
  let job = running.get(id);
  if (!job) {
    job = run(bookId, page, id).finally(() => running.delete(id));
    running.set(id, job);
  }
  return job;
}

async function run(bookId: string, n: number, id: string) {
  if (!(await db.pages.get(id))?.blocks) await cloudPage(bookId, n, id);
  const rec = await db.pages.get(id);
  const book = await db.books.get(bookId);
  if (!rec || !book || rec.blocks || !rec.rawText) return;

  let names: string[] = [];
  try { const v = JSON.parse(book.storyBible); if (Array.isArray(v)) names = v; } catch { /* old comic notes */ }

  const s = await getSettings();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (s.byoAccountId && s.byoApiToken) {
    headers["X-CF-Account-Id"] = s.byoAccountId;
    headers["X-CF-Api-Token"] = s.byoApiToken;
  }

  const units = splitUnits(rec.rawText);
  const blocks: Block[] = [];
  for (let at = 0; at < units.length; at += 60) {
    const part = units.slice(at, at + 60);
    const res = await fetch(`${URL_}/api/format`, {
      method: "POST", headers,
      body: JSON.stringify({ units: part, characters: names }),
    });
    if (res.status === 429) throw new QuotaExceededError("Today's free AI quota is used up.");
    if (!res.ok) throw new Error(`Formatting failed (${res.status}).`);
    await addLocalNeurons(Number(res.headers.get("X-Neurons-Used") || 0));
    const { labels } = (await res.json()) as { labels?: { i: number; type: BlockType; speaker?: string }[] };
    if (!Array.isArray(labels)) throw new Error("The AI reply was unreadable.");

    part.forEach((text, i) => {
      const l = labels.find((x) => Number(x.i) === i);
      const type = l && TYPES.includes(l.type) ? l.type : "narration";
      const speaker = type === "dialogue" || type === "thought" ? l?.speaker || "Unknown" : undefined;
      if (speaker && speaker !== "Unknown" && !names.includes(speaker)) names.push(speaker);
      const last = blocks[blocks.length - 1];
      if (last && last.type === type && last.speaker === speaker) last.text += text;
      else blocks.push({ type, speaker, text });
    });
  }
  await db.pages.update(id, { blocks, status: "ready" });
  await cloudPage(bookId, n, id, blocks);
  if (blocks.length) await supabase?.rpc("increment_usage", { p_neurons: 0, p_pages: 1 });
  await db.books.update(bookId, { storyBible: JSON.stringify(names.slice(-40)) });
}