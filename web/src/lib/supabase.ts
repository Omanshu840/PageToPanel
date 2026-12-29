import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import type { BookRecord, PageImageRecord, PageRecord } from "../types";
import { addLocalEgress, db } from "./db";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || "";
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || "";

export const isSupabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
  : null;

let cloudPaused = false;

export function isCloudPaused(): boolean {
  return cloudPaused;
}

function markPauseIfNeeded(err: unknown): boolean {
  const msg = String((err as Error)?.message || err || "");
  if (/failed to fetch|network|503|504|paused|timeout/i.test(msg)) {
    cloudPaused = true;
    return true;
  }
  return false;
}

export async function getCurrentUser(): Promise<User | null> {
  if (!supabase) return null;
  try {
    const { data } = await supabase.auth.getUser();
    cloudPaused = false;
    return data.user ?? null;
  } catch (err) {
    markPauseIfNeeded(err);
    return null;
  }
}

export async function signInWithEmail(email: string, password: string): Promise<string | null> {
  if (!supabase) return "Supabase is not configured.";
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return error.message;
  cloudPaused = false;
  return null;
}

export async function signUpWithEmail(email: string, password: string): Promise<string | null> {
  if (!supabase) return "Supabase is not configured.";
  const { error } = await supabase.auth.signUp({ email, password });
  if (error) return error.message;
  cloudPaused = false;
  return null;
}

export async function signOutCloud(): Promise<void> {
  if (!supabase) return;
  await supabase.auth.signOut();
}

export async function syncBookToCloud(book: BookRecord): Promise<string | undefined> {
  if (!supabase) return undefined;
  const user = await getCurrentUser();
  if (!user) return undefined;

  try {
    const { data, error } = await supabase
      .from("books")
      .upsert(
        {
          user_id: user.id,
          file_hash: book.fileHash,
          title: book.title,
          total_pages: book.totalPages,
          current_page: book.currentPage,
          art_style: book.artStyle,
          quality_mode: book.qualityMode,
          story_bible: book.storyBible,
          last_read_at: new Date(book.lastReadAt).toISOString(),
        },
        { onConflict: "user_id,file_hash" }
      )
      .select("id")
      .single();

    if (error) throw error;
    cloudPaused = false;
    if (data?.id && data.id !== book.cloudId) {
      await db.books.update(book.id, { cloudId: data.id });
    }
    return data?.id;
  } catch (err) {
    markPauseIfNeeded(err);
    return undefined;
  }
}

export async function syncPageToCloud(
  book: BookRecord,
  page: PageRecord,
  pageImage?: PageImageRecord
): Promise<void> {
  if (!supabase) return;
  const user = await getCurrentUser();
  if (!user) return;

  try {
    const cloudBookId = book.cloudId || (await syncBookToCloud(book));
    if (!cloudBookId) return;

    let storagePath = page.storagePath ?? null;

    if (pageImage && !page.isBlank) {
      storagePath = `${user.id}/${cloudBookId}/p${String(page.pageNumber).padStart(4, "0")}.webp`;
      const { error: uploadErr } = await supabase.storage
        .from("comic-pages")
        .upload(storagePath, pageImage.imageBlob, {
          contentType: "image/webp",
          cacheControl: "31536000",
          upsert: true,
        });
      if (uploadErr) throw uploadErr;
      await db.pages.update(page.id, { storagePath });
    }

    const { error: pageErr } = await supabase.from("comic_pages").upsert(
      {
        book_id: cloudBookId,
        user_id: user.id,
        page_number: page.pageNumber,
        status: page.status,
        is_blank: Boolean(page.isBlank),
        page_prompt: page.pagePrompt ?? null,
        transcript_json: page.transcript ?? null,
        storage_path: storagePath,
        size_bytes: pageImage?.sizeBytes ?? 0,
        width: pageImage?.width ?? 768,
        height: pageImage?.height ?? 1024,
        neurons_used: page.neuronsUsed ?? 0,
        generated_at: page.generatedAt
          ? new Date(page.generatedAt).toISOString()
          : new Date().toISOString(),
      },
      { onConflict: "book_id,page_number" }
    );

    if (pageErr) throw pageErr;

    if ((page.neuronsUsed ?? 0) > 0) {
      await supabase.rpc("increment_usage", {
        p_neurons: page.neuronsUsed ?? 0,
        p_pages: 1,
      });
    }
    cloudPaused = false;
  } catch (err) {
    markPauseIfNeeded(err);
  }
}

export async function pullCloudBooksList(): Promise<void> {
  if (!supabase) return;
  const user = await getCurrentUser();
  if (!user) return;

  try {
    const { data, error } = await supabase
      .from("books")
      .select("*")
      .order("last_read_at", { ascending: false });

    if (error || !data) throw error;
    cloudPaused = false;

    for (const row of data) {
      const existing = await db.books.get(row.file_hash);
      if (!existing) {
        await db.books.put({
          id: row.file_hash,
          cloudId: row.id,
          fileHash: row.file_hash,
          title: row.title,
          totalPages: row.total_pages,
          currentPage: row.current_page,
          artStyle: row.art_style,
          qualityMode: row.quality_mode || "economy",
          storyBible: row.story_bible || "",
          createdAt: new Date(row.created_at).getTime(),
          lastReadAt: new Date(row.last_read_at).getTime(),
        });
      } else if (!existing.cloudId) {
        await db.books.update(existing.id, { cloudId: row.id });
      }
    }
  } catch (err) {
    markPauseIfNeeded(err);
  }
}

export async function lazyPullPageFromCloud(
  book: BookRecord,
  pageNumber: number
): Promise<boolean> {
  if (!supabase || !book.cloudId) return false;
  const user = await getCurrentUser();
  if (!user) return false;

  try {
    const { data: pageRow, error } = await supabase
      .from("comic_pages")
      .select("*")
      .eq("book_id", book.cloudId)
      .eq("page_number", pageNumber)
      .eq("status", "ready")
      .maybeSingle();

    if (error || !pageRow) return false;

    const pageId = `${book.id}:${pageNumber}`;

    if (pageRow.storage_path && !pageRow.is_blank) {
      const { data: blob, error: dlErr } = await supabase.storage
        .from("comic-pages")
        .download(pageRow.storage_path);

      if (dlErr || !blob) return false;
      await addLocalEgress(blob.size);

      await db.pageImages.put({
        id: pageId,
        bookId: book.id,
        pageNumber,
        imageBlob: blob,
        sizeBytes: blob.size,
        width: pageRow.width || 768,
        height: pageRow.height || 1024,
      });
    }

    await db.pages.put({
      id: pageId,
      bookId: book.id,
      pageNumber,
      rawText: "",
      status: "ready",
      isBlank: Boolean(pageRow.is_blank),
      pagePrompt: pageRow.page_prompt || undefined,
      transcript: pageRow.transcript_json || undefined,
      storagePath: pageRow.storage_path || undefined,
      sizeBytes: pageRow.size_bytes || 0,
      width: pageRow.width || 768,
      height: pageRow.height || 1024,
      neuronsUsed: pageRow.neurons_used || 0,
      retryCount: 0,
      generatedAt: pageRow.generated_at ? new Date(pageRow.generated_at).getTime() : Date.now(),
    });

    cloudPaused = false;
    return true;
  } catch (err) {
    markPauseIfNeeded(err);
    return false;
  }
}

export async function fetchCloudQuotaStats(): Promise<{
  dbBytes: number;
  storageBytes: number;
  todayNeurons: number;
} | null> {
  if (!supabase) return null;
  const user = await getCurrentUser();
  if (!user) return null;

  try {
    const { data, error } = await supabase.rpc("get_quota_stats");
    if (error || !data) throw error;
    cloudPaused = false;
    return {
      dbBytes: Number(data.db_bytes || 0),
      storageBytes: Number(data.storage_bytes || 0),
      todayNeurons: Number(data.today_neurons || 0),
    };
  } catch (err) {
    markPauseIfNeeded(err);
    return null;
  }
}

export async function pruneCloudImagesForBook(book: BookRecord): Promise<number> {
  if (!supabase || !book.cloudId) return 0;
  const user = await getCurrentUser();
  if (!user) return 0;

  const { data: pages } = await supabase
    .from("comic_pages")
    .select("storage_path")
    .eq("book_id", book.cloudId)
    .not("storage_path", "is", null);

  if (!pages || pages.length === 0) return 0;

  const paths = pages.map((p) => p.storage_path as string);
  await supabase.storage.from("comic-pages").remove(paths);
  await supabase
    .from("comic_pages")
    .update({ storage_path: null, size_bytes: 0 })
    .eq("book_id", book.cloudId);

  return paths.length;
}