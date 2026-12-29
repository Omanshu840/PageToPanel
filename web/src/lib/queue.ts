import type { BookRecord, PageImageRecord, PageRecord } from "../types";
import {
  generateFullComicPageImage,
  generatePageDirection,
  QuotaExceededError,
} from "./aiClient";
import { db } from "./db";
import { compressToWebP } from "./image";
import { lazyPullPageFromCloud, syncBookToCloud, syncPageToCloud } from "./supabase";

const LOOKAHEAD_WINDOW = 5;
const BLANK_CHAR_THRESHOLD = 40;

export interface QueueState {
  activePage: number | null;
  queuedPages: number[];
  pausedForQuota: boolean;
  lastError: string | null;
}

type Listener = (state: QueueState) => void;

class ComicGenerationQueue {
  private bookId: string | null = null;
  private queue: number[] = [];
  private activePage: number | null = null;
  private running = false;
  private pausedForQuota = false;
  private lastError: string | null = null;
  private abortController: AbortController | null = null;
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.getSnapshot());
    return () => this.listeners.delete(fn);
  }

  getSnapshot(): QueueState {
    return {
      activePage: this.activePage,
      queuedPages: [...this.queue],
      pausedForQuota: this.pausedForQuota,
      lastError: this.lastError,
    };
  }

  private emit() {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }

  attachBook(bookId: string) {
    if (this.bookId === bookId) return;
    this.abortAll();
    this.bookId = bookId;
    this.pausedForQuota = false;
    this.lastError = null;
    this.emit();
  }

  abortAll() {
    this.abortController?.abort();
    this.abortController = null;
    this.queue = [];
    this.activePage = null;
    this.running = false;
    this.emit();
  }

  resumeAfterQuotaReset() {
    this.pausedForQuota = false;
    this.lastError = null;
    this.emit();
    void this.processNext();
  }

  /** Initial 5-page buffer starting from anchor (default Page 1) */
  async ensureInitialWindow(book: BookRecord, startPage = 1) {
    this.attachBook(book.id);
    const pagesToQueue: number[] = [];
    let cursor = startPage;
    let realPagesQueued = 0;

    while (cursor <= book.totalPages && realPagesQueued < LOOKAHEAD_WINDOW) {
      const page = await db.pages.get(`${book.id}:${cursor}`);
      if (!page || page.status === "idle" || page.status === "error") {
        pagesToQueue.push(cursor);
      }
      if (!page || page.rawText.trim().length >= BLANK_CHAR_THRESHOLD) {
        realPagesQueued++;
      }
      cursor++;
    }

    this.enqueueMany(pagesToQueue, false);
  }

  /** Sliding window trigger: user finished Page N -> generate Page N + 5 */
  async onPageCompleted(book: BookRecord, completedPage: number) {
    this.attachBook(book.id);
    const targetPage = completedPage + LOOKAHEAD_WINDOW;
    if (targetPage > book.totalPages) return;

    const existing = await db.pages.get(`${book.id}:${targetPage}`);
    if (!existing || existing.status === "idle" || existing.status === "error") {
      this.enqueueMany([targetPage], false);
    }
  }

  /** Jump / gap recovery: prioritize K immediately, then K+1..K+4 */
  async onJumpToPage(book: BookRecord, targetPage: number) {
    this.attachBook(book.id);
    const urgent: number[] = [];
    for (
      let p = targetPage;
      p < Math.min(book.totalPages + 1, targetPage + LOOKAHEAD_WINDOW);
      p++
    ) {
      const existing = await db.pages.get(`${book.id}:${p}`);
      if (!existing || existing.status === "idle" || existing.status === "error") {
        urgent.push(p);
      }
    }
    this.enqueueMany(urgent, true);
  }

  /** Force regenerate a specific full page */
  async regeneratePage(book: BookRecord, pageNumber: number) {
    this.attachBook(book.id);
    const pageId = `${book.id}:${pageNumber}`;
    await db.pageImages.delete(pageId);
    await db.pages.update(pageId, { status: "idle", errorMsg: undefined });
    this.enqueueMany([pageNumber], true);
  }

  private enqueueMany(pageNumbers: number[], prioritize: boolean) {
    const filtered = pageNumbers.filter(
      (p) => p !== this.activePage && !this.queue.includes(p)
    );
    if (filtered.length === 0) return;

    if (prioritize) {
      this.queue = [...filtered, ...this.queue.filter((p) => !filtered.includes(p))];
    } else {
      this.queue.push(...filtered);
    }
    this.emit();

    if (!this.running && !this.pausedForQuota) {
      void this.processNext();
    }
  }

  private async processNext(): Promise<void> {
    if (this.running || this.pausedForQuota || !this.bookId) return;
    const nextPageNum = this.queue.shift();
    if (nextPageNum === undefined) {
      this.activePage = null;
      this.emit();
      return;
    }

    this.running = true;
    this.activePage = nextPageNum;
    this.lastError = null;
    this.emit();

    const currentBookId = this.bookId;
    const controller = new AbortController();
    this.abortController = controller;

    try {
      const book = await db.books.get(currentBookId);
      if (!book) return;

      const pageId = `${book.id}:${nextPageNum}`;
      let page = await db.pages.get(pageId);

      // 1. Try lazy pull from Supabase first (cross-device zero-neuron resume)
      if (!page || page.status !== "ready") {
        const pulled = await lazyPullPageFromCloud(book, nextPageNum);
        if (pulled) return;
      }

      if (!page) {
        page = {
          id: pageId,
          bookId: book.id,
          pageNumber: nextPageNum,
          rawText: "",
          status: "queued",
          retryCount: 0,
        };
        await db.pages.put(page);
      }

      // 2. Skip blank / copyright / divider pages (< 40 chars)
      if (page.rawText.trim().length < BLANK_CHAR_THRESHOLD) {
        await db.pages.update(pageId, {
          status: "ready",
          isBlank: true,
          generatedAt: Date.now(),
        });
        const replacement = nextPageNum + LOOKAHEAD_WINDOW;
        if (replacement <= book.totalPages) {
          this.enqueueMany([replacement], false);
        }
        return;
      }

      // 3. Stage A: LLM crafts ONE cohesive full-page comic prompt + Story Bible
      await db.pages.update(pageId, { status: "scripting", errorMsg: undefined });

      let dirRes;
      try {
        dirRes = await generatePageDirection({
          pageNumber: nextPageNum,
          text: page.rawText,
          storyBible: book.storyBible,
          artStyle: book.artStyle,
          signal: controller.signal,
        });
      } catch (firstErr) {
        if (firstErr instanceof QuotaExceededError || controller.signal.aborted) {
          throw firstErr;
        }
        dirRes = await generatePageDirection({
          pageNumber: nextPageNum,
          text: page.rawText,
          storyBible: book.storyBible,
          artStyle: book.artStyle,
          strictRetry: true,
          signal: controller.signal,
        });
      }

      const direction = dirRes.direction;
      const nextStoryBible = direction.story_bible_update?.trim()
        ? direction.story_bible_update.trim().slice(0, 600)
        : book.storyBible;

      if (nextStoryBible !== book.storyBible) {
        await db.books.update(book.id, { storyBible: nextStoryBible });
        book.storyBible = nextStoryBible;
      }

      // 4. Stage B: Generate 1 full comic page image (model decides panel layout)
      await db.pages.update(pageId, {
        status: "imaging",
        pagePrompt: direction.page_prompt,
        transcript: direction.transcript,
      });

      const fullPrompt = [
        `Full vertical comic book page in ${book.artStyle} art style with dynamic multi-panel sequential storytelling layout, crisp ink borders, clean white gutters.`,
        nextStoryBible ? `Character & world consistency: ${nextStoryBible.slice(0, 260)}.` : "",
        direction.page_prompt,
      ]
        .filter(Boolean)
        .join(" ");

      const imgRes = await generateFullComicPageImage({
        prompt: fullPrompt,
        qualityMode: book.qualityMode,
        signal: controller.signal,
      });

      const totalPageNeurons = dirRes.neuronsUsed + imgRes.neuronsUsed;
      const compressed = await compressToWebP(imgRes.rawBlob, 896, 0.82);

      const pageImage: PageImageRecord = {
        id: pageId,
        bookId: book.id,
        pageNumber: nextPageNum,
        imageBlob: compressed.blob,
        sizeBytes: compressed.blob.size,
        width: compressed.width,
        height: compressed.height,
      };
      await db.pageImages.put(pageImage);

      const finalPage: PageRecord = {
        ...page,
        status: "ready",
        isBlank: false,
        pagePrompt: fullPrompt,
        transcript: direction.transcript,
        sizeBytes: compressed.blob.size,
        width: compressed.width,
        height: compressed.height,
        neuronsUsed: totalPageNeurons,
        generatedAt: Date.now(),
      };
      await db.pages.put(finalPage);

      // 5. Async Write-Through Cloud Sync to Supabase
      void syncBookToCloud(book).then(() => syncPageToCloud(book, finalPage, pageImage));
    } catch (err) {
      if (controller.signal.aborted) return;

      if (err instanceof QuotaExceededError) {
        this.pausedForQuota = true;
        this.lastError = err.message;
        this.queue.unshift(nextPageNum);
        await db.pages.update(`${currentBookId}:${nextPageNum}`, {
          status: "idle",
          errorMsg: err.message,
        });
      } else {
        const msg = (err as Error)?.message || "Generation failed";
        this.lastError = msg;
        await db.pages.update(`${currentBookId}:${nextPageNum}`, {
          status: "error",
          errorMsg: msg,
        });
      }
    } finally {
      this.running = false;
      this.activePage = null;
      this.emit();
      if (!this.pausedForQuota && this.queue.length > 0 && this.bookId === currentBookId) {
        void this.processNext();
      }
    }
  }
}

export const generationQueue = new ComicGenerationQueue();