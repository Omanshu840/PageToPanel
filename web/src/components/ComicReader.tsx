import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Columns2,
  FileText,
  Loader2,
  Maximize2,
  MessageSquareText,
  RotateCcw,
  X,
} from "lucide-react";
import type { BookRecord, PageImageRecord, PageRecord } from "../types";
import { db } from "../lib/db";
import { generationQueue, type QueueState } from "../lib/queue";
import { syncBookToCloud } from "../lib/supabase";

interface ComicReaderProps {
  book: BookRecord;
  onBack: () => void;
}

export const ComicReader: React.FC<ComicReaderProps> = ({ book, onBack }) => {
  const [currentPage, setCurrentPage] = useState<number>(book.currentPage || 1);
  const [pageRecord, setPageRecord] = useState<PageRecord | null>(null);
  const [pageImage, setPageImage] = useState<PageImageRecord | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [windowStatuses, setWindowStatuses] = useState<Array<{ page: number; status: string }>>([]);
  const [queueState, setQueueState] = useState<QueueState>(generationQueue.getSnapshot());

  const [showTextPanel, setShowTextPanel] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  const completedPagesRef = useRef<Set<number>>(new Set());
  const touchStartX = useRef<number | null>(null);
  const scrollTimerRef = useRef<number | null>(null);

  // Subscribe to queue & kick off initial 5-page buffer
  useEffect(() => {
    const unsub = generationQueue.subscribe(setQueueState);
    void generationQueue.ensureInitialWindow(book, book.currentPage || 1);
    return () => unsub();
  }, [book.id]);

  // Poll lightweight page metadata & load current page image blob
  useEffect(() => {
    let active = true;
    const loadPage = async () => {
      const pageId = `${book.id}:${currentPage}`;
      const [p, img] = await Promise.all([
        db.pages.get(pageId),
        db.pageImages.get(pageId),
      ]);

      const bufferWindow: Array<{ page: number; status: string }> = [];
      for (let i = currentPage; i < Math.min(book.totalPages + 1, currentPage + 6); i++) {
        const rec = await db.pages.get(`${book.id}:${i}`);
        bufferWindow.push({ page: i, status: rec?.status || "idle" });
      }

      if (!active) return;
      setPageRecord(p || null);
      setPageImage((prev) =>
        prev?.id === img?.id && prev?.sizeBytes === img?.sizeBytes ? prev : img || null
      );
      setWindowStatuses(bufferWindow);
    };

    void loadPage();
    const interval = setInterval(() => void loadPage(), 1200);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [book.id, book.totalPages, currentPage, queueState.activePage]);

  // Manage Object URL lifecycle for the single full-page image
  useEffect(() => {
    if (!pageImage?.imageBlob) {
      setImageUrl(null);
      return;
    }
    const url = URL.createObjectURL(pageImage.imageBlob);
    setImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [pageImage]);

  // Mark page N finished -> trigger Page N + 5 generation
  const markPageFinished = (pageNum: number) => {
    if (completedPagesRef.current.has(pageNum)) return;
    completedPagesRef.current.add(pageNum);
    void generationQueue.onPageCompleted(book, pageNum);
  };

  // Scroll completion trigger (85% scrolled + 2s dwell)
  useEffect(() => {
    const onScroll = () => {
      const scrollBottom = window.innerHeight + window.scrollY;
      const docHeight = document.documentElement.scrollHeight;
      if (docHeight > 0 && scrollBottom / docHeight >= 0.85) {
        if (!scrollTimerRef.current) {
          scrollTimerRef.current = window.setTimeout(() => {
            markPageFinished(currentPage);
          }, 2000);
        }
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (scrollTimerRef.current) {
        clearTimeout(scrollTimerRef.current);
        scrollTimerRef.current = null;
      }
    };
  }, [currentPage]);

  const navigateTo = async (nextPage: number, isSequentialForward = false) => {
    const clamped = Math.min(book.totalPages, Math.max(1, nextPage));
    if (isSequentialForward) {
      markPageFinished(currentPage);
    }
    setCurrentPage(clamped);
    setZoomed(false);
    window.scrollTo({ top: 0, behavior: "smooth" });

    await db.books.update(book.id, { currentPage: clamped, lastReadAt: Date.now() });
    void syncBookToCloud({ ...book, currentPage: clamped, lastReadAt: Date.now() });

    const targetRec = await db.pages.get(`${book.id}:${clamped}`);
    if (!targetRec || targetRec.status !== "ready") {
      void generationQueue.onJumpToPage(book, clamped);
    }
  };

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "Escape" && zoomed) {
        setZoomed(false);
        return;
      }
      if (e.key === "ArrowRight") void navigateTo(currentPage + 1, true);
      if (e.key === "ArrowLeft") void navigateTo(currentPage - 1, false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [currentPage, zoomed]);

  return (
    <div
      className="mx-auto max-w-7xl px-3 pb-24 pt-3 sm:px-6"
      onTouchStart={(e) => {
        if (zoomed) return;
        touchStartX.current = e.touches[0].clientX;
      }}
      onTouchEnd={(e) => {
        if (zoomed || touchStartX.current === null) return;
        const delta = e.changedTouches[0].clientX - touchStartX.current;
        touchStartX.current = null;
        if (delta < -60) void navigateTo(currentPage + 1, true);
        if (delta > 60) void navigateTo(currentPage - 1, false);
      }}
    >
      {/* Top Reader Toolbar */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/80 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <button
            onClick={onBack}
            className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-slate-700 hover:bg-slate-800"
            aria-label="Back to library"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-bold">{book.title}</h2>
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <span>Buffer:</span>
              {windowStatuses.map((ws) => (
                <span
                  key={ws.page}
                  title={`Page ${ws.page}: ${ws.status}`}
                  className={`inline-block h-2.5 w-2.5 rounded-full ${
                    ws.status === "ready"
                      ? "bg-emerald-400"
                      : ws.page === queueState.activePage
                      ? "animate-pulse bg-amber-400"
                      : ws.status === "error"
                      ? "bg-rose-500"
                      : "bg-slate-700"
                  }`}
                />
              ))}
              {queueState.activePage && (
                <span className="ml-1 text-amber-300">Gen p.{queueState.activePage}…</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setShowTextPanel((v) => !v)}
            className={`flex min-h-[40px] items-center gap-1.5 rounded-lg border px-2.5 text-xs ${
              showTextPanel
                ? "border-amber-400 bg-amber-400/10 text-amber-300"
                : "border-slate-700 hover:bg-slate-800"
            }`}
            title="Toggle Dialogue Transcript & Original Text"
          >
            <Columns2 className="hidden h-4 w-4 lg:block" />
            <MessageSquareText className="h-4 w-4 lg:hidden" />
            <span className="hidden sm:inline">Text / Script</span>
          </button>

          {imageUrl && (
            <button
              onClick={() => setZoomed(true)}
              className="flex min-h-[40px] items-center gap-1 rounded-lg border border-slate-700 px-2.5 text-xs hover:bg-slate-800"
              title="Fullscreen Zoom"
            >
              <Maximize2 className="h-4 w-4" />
            </button>
          )}

          <button
            onClick={() => void generationQueue.regeneratePage(book, currentPage)}
            className="flex min-h-[40px] items-center gap-1 rounded-lg border border-slate-700 px-2.5 text-xs hover:bg-slate-800"
            title="Regenerate this comic page"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {queueState.pausedForQuota && (
        <div className="mb-4 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
          Daily Cloudflare AI free-tier limit reached. Background lookahead is paused — all generated pages remain readable. Open the Usage Pill above for the UTC reset countdown or BYO key settings.
        </div>
      )}

      {/* Main Content Area (Single Comic Page + Optional Text Companion) */}
      <div className={`grid items-start gap-6 ${showTextPanel ? "lg:grid-cols-12" : "grid-cols-1"}`}>
        <div className={showTextPanel ? "lg:col-span-8" : ""}>
          {pageRecord?.isBlank ? (
            <div className="mx-auto max-w-xl rounded-2xl border-2 border-slate-800 bg-slate-900/60 p-10 text-center">
              <FileText className="mx-auto h-8 w-8 text-slate-500" />
              <p className="mt-3 text-sm font-semibold text-slate-300">
                Page {currentPage} — Divider / Minimal Text
              </p>
              <p className="mt-2 whitespace-pre-wrap text-xs text-slate-400">
                {pageRecord.rawText || "(Blank page skipped to save AI Neurons)"}
              </p>
            </div>
          ) : pageRecord?.status === "ready" && imageUrl ? (
            <div className="mx-auto max-w-2xl">
              <div
                onClick={() => setZoomed(true)}
                className="group relative cursor-zoom-in overflow-hidden rounded-2xl border-4 border-slate-900 bg-slate-950 shadow-comic ring-1 ring-slate-700"
              >
                <img
                  src={imageUrl}
                  alt={`Comic Page ${currentPage} of ${book.title}`}
                  className="mx-auto block h-auto w-full object-contain"
                />
                <span className="pointer-events-none absolute bottom-3 right-3 rounded-full bg-slate-950/75 px-2.5 py-1 text-[11px] font-medium text-slate-200 opacity-0 backdrop-blur transition group-hover:opacity-100">
                  Tap to zoom
                </span>
              </div>
            </div>
          ) : pageRecord?.status === "error" ? (
            <div className="mx-auto max-w-lg rounded-2xl border border-rose-500/40 bg-rose-500/10 p-8 text-center">
              <p className="font-bold text-rose-300">Could not generate Page {currentPage}</p>
              <p className="mt-1 text-xs text-rose-200/80">{pageRecord.errorMsg}</p>
              <button
                onClick={() => void generationQueue.regeneratePage(book, currentPage)}
                className="mt-4 rounded-lg bg-amber-400 px-4 py-2 text-xs font-bold text-slate-950"
              >
                Retry Page {currentPage}
              </button>
            </div>
          ) : (
            <div className="mx-auto flex aspect-[3/4] max-w-xl flex-col items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/60 p-10 text-center">
              <Loader2 className="h-10 w-10 animate-spin text-amber-400" />
              <p className="mt-4 font-bold">
                {pageRecord?.status === "scripting"
                  ? `Planning comic layout for Page ${currentPage}...`
                  : pageRecord?.status === "imaging"
                  ? `Illustrating full comic Page ${currentPage}...`
                  : `Queued Page ${currentPage} for generation...`}
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Pages {currentPage}–{Math.min(book.totalPages, currentPage + 4)} buffer automatically as you read.
              </p>
            </div>
          )}
        </div>

        {/* Optional Readable Dialogue Transcript & Original PDF Text */}
        {showTextPanel && (
          <aside className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-4 lg:col-span-4">
            {pageRecord?.transcript && pageRecord.transcript.length > 0 && (
              <div>
                <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-amber-300">
                  Page {currentPage} Dialogue & Captions
                </h3>
                <div className="space-y-2 text-xs">
                  {pageRecord.transcript.map((line, i) => (
                    <div
                      key={i}
                      className={`rounded-lg p-2.5 ${
                        line.type === "caption"
                          ? "border border-amber-400/30 bg-amber-400/10 text-amber-100"
                          : "border border-slate-700 bg-slate-950 text-slate-200"
                      }`}
                    >
                      {line.speaker && (
                        <span className="mr-1.5 font-bold uppercase text-amber-300">
                          {line.speaker}:
                        </span>
                      )}
                      <span>{line.text}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-400">
                Original PDF Text — Page {currentPage}
              </h3>
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-300">
                {pageRecord?.rawText || "Original PDF text unavailable (synced from cloud)."}
              </p>
            </div>
          </aside>
        )}
      </div>

      {/* Fullscreen Lightbox Zoom Modal */}
      {zoomed && imageUrl && (
        <div
          onClick={() => setZoomed(false)}
          className="fixed inset-0 z-50 flex items-center justify-center overflow-auto bg-black/95 p-2 sm:p-6"
        >
          <button
            onClick={() => setZoomed(false)}
            className="fixed right-4 top-4 z-50 rounded-full bg-slate-900/90 p-2.5 text-white ring-1 ring-slate-700 hover:bg-slate-800"
            aria-label="Close zoom"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={imageUrl}
            alt={`Zoomed Comic Page ${currentPage}`}
            onClick={(e) => e.stopPropagation()}
            className="max-h-none w-full max-w-4xl rounded-lg object-contain"
          />
        </div>
      )}

      {/* Sticky Bottom Navigation Bar */}
      <div className="fixed bottom-0 left-0 right-0 z-30 border-t border-slate-800 bg-slate-950/95 px-4 pt-2 pb-safe backdrop-blur-md">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
          <button
            disabled={currentPage <= 1}
            onClick={() => void navigateTo(currentPage - 1, false)}
            className="flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-700 px-3 text-sm font-semibold disabled:opacity-40 hover:bg-slate-800"
          >
            <ChevronLeft className="h-4 w-4" /> Prev
          </button>

          <div className="flex flex-1 flex-col items-center gap-1">
            <span className="text-xs font-bold text-slate-200">
              Page {currentPage} / {book.totalPages}
            </span>
            <input
              type="range"
              min={1}
              max={book.totalPages}
              value={currentPage}
              onChange={(e) => void navigateTo(Number(e.target.value), false)}
              className="w-full max-w-xs accent-amber-400"
              aria-label="Jump to page"
            />
          </div>

          <button
            disabled={currentPage >= book.totalPages}
            onClick={() => void navigateTo(currentPage + 1, true)}
            className="flex min-h-[44px] items-center gap-1 rounded-xl bg-amber-400 px-4 text-sm font-bold text-slate-950 disabled:opacity-40 hover:bg-amber-300"
          >
            Next <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
};