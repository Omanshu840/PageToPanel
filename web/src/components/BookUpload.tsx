import React, { useState } from "react";
import { BookOpen, Loader2, Sparkles, Trash2, Upload } from "lucide-react";
import type { ArtStyle, BookRecord, QualityMode } from "../types";
import { db } from "../lib/db";
import { parsePdfFile } from "../lib/pdf";
import { syncBookToCloud } from "../lib/supabase";

const ART_STYLES: ArtStyle[] = [
  "Graphic Novel",
  "Manga B&W",
  "Watercolor Storybook",
  "Retro Comic",
];

interface BookUploadProps {
  books: BookRecord[];
  onOpenBook: (book: BookRecord) => void;
  onRefreshBooks: () => void;
}

export const BookUpload: React.FC<BookUploadProps> = ({
  books,
  onOpenBook,
  onRefreshBooks,
}) => {
  const [artStyle, setArtStyle] = useState<ArtStyle>("Graphic Novel");
  const [qualityMode, setQualityMode] = useState<QualityMode>("economy");
  const [parsing, setParsing] = useState(false);
  const [progressText, setProgressText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      setError("Please select a valid .pdf file.");
      return;
    }

    setError(null);
    setParsing(true);
    setProgressText("Extracting pages locally...");

    try {
      const parsed = await parsePdfFile(file, (curr, total) => {
        setProgressText(`Extracting page ${curr} of ${total}...`);
      });

      const now = Date.now();
      const existing = await db.books.get(parsed.fileHash);

      const book: BookRecord = existing
        ? { ...existing, lastReadAt: now }
        : {
            id: parsed.fileHash,
            fileHash: parsed.fileHash,
            title: parsed.title,
            totalPages: parsed.totalPages,
            currentPage: 1,
            artStyle,
            qualityMode,
            storyBible: "",
            createdAt: now,
            lastReadAt: now,
          };

      await db.books.put(book);

      for (let i = 0; i < parsed.pagesText.length; i++) {
        const pageNum = i + 1;
        const pageId = `${book.id}:${pageNum}`;
        const existingPage = await db.pages.get(pageId);
        if (!existingPage) {
          await db.pages.put({
            id: pageId,
            bookId: book.id,
            pageNumber: pageNum,
            rawText: parsed.pagesText[i],
            status: "idle",
            retryCount: 0,
          });
        } else if (!existingPage.rawText && parsed.pagesText[i]) {
          await db.pages.update(pageId, { rawText: parsed.pagesText[i] });
        }
      }

      void syncBookToCloud(book);
      onRefreshBooks();
      onOpenBook(book);
    } catch (err) {
      setError((err as Error)?.message || "Failed to parse PDF.");
    } finally {
      setParsing(false);
      setProgressText("");
    }
  };

  const handleDeleteLocal = async (e: React.MouseEvent, bookId: string) => {
    e.stopPropagation();
    await db.pageImages.where("bookId").equals(bookId).delete();
    await db.pages.where("bookId").equals(bookId).delete();
    await db.books.delete(bookId);
    onRefreshBooks();
  };

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <div className="mb-8 text-center">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-400/10 px-3 py-1 text-xs font-semibold text-amber-300">
          <Sparkles className="h-3.5 w-3.5" /> Full-Page Comic AI · N+5 Lazy Pipeline
        </span>
        <h1 className="mt-3 text-3xl font-black tracking-tight sm:text-4xl">
          Turn Any Book PDF into a Comic
        </h1>
        <p className="mt-2 text-sm text-slate-400">
          Generates 1 complete comic page per book page with AI-composed panel layouts. Buffers pages 1–5 upfront, then lazily creates page N+5 as you read.
        </p>
      </div>

      {/* Style & Model Controls */}
      <div className="mb-6 grid gap-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-4 sm:grid-cols-2">
        <div>
          <label className="mb-1.5 block text-xs font-semibold text-slate-300">Art Style</label>
          <select
            value={artStyle}
            onChange={(e) => setArtStyle(e.target.value as ArtStyle)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
          >
            {ART_STYLES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-semibold text-slate-300">
            FLUX.2 Quality & Neuron Budget
          </label>
          <select
            value={qualityMode}
            onChange={(e) => setQualityMode(e.target.value as QualityMode)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
          >
            <option value="economy">Economy — FLUX.2 Klein 4B (Fastest, Max Pages/Day)</option>
            <option value="standard">Standard — FLUX.2 Klein 9B (Sharper Panels & Text)</option>
            <option value="high">High Detail — FLUX.2 Dev (Best Layout & Lettering)</option>
          </select>
        </div>
      </div>

      {/* Dropzone */}
      <label
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void handleFile(e.dataTransfer.files?.[0]);
        }}
        className="flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-700 bg-slate-900/40 p-10 text-center transition hover:border-amber-400 hover:bg-slate-900/80"
      >
        {parsing ? (
          <>
            <Loader2 className="h-10 w-10 animate-spin text-amber-400" />
            <p className="mt-3 text-sm font-semibold text-amber-300">{progressText}</p>
          </>
        ) : (
          <>
            <Upload className="h-10 w-10 text-amber-400" />
            <p className="mt-3 text-base font-bold">Drop a Book PDF here, or click to browse</p>
            <p className="mt-1 text-xs text-slate-400">
              Parsed 100% client-side in your browser. Zero PDF file uploads.
            </p>
          </>
        )}
        <input
          type="file"
          accept="application/pdf"
          className="hidden"
          disabled={parsing}
          onChange={(e) => void handleFile(e.target.files?.[0])}
        />
      </label>

      {error && (
        <div className="mt-4 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200">
          {error}
        </div>
      )}

      {/* Existing Library */}
      {books.length > 0 && (
        <section className="mt-10">
          <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-slate-400">
            Your Comic Library
          </h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {books.map((book) => (
              <div
                key={book.id}
                onClick={() => onOpenBook(book)}
                className="group flex cursor-pointer items-center justify-between rounded-xl border border-slate-800 bg-slate-900/70 p-4 transition hover:border-amber-400"
              >
                <div className="min-w-0 pr-3">
                  <div className="flex items-center gap-2">
                    <BookOpen className="h-4 w-4 shrink-0 text-amber-400" />
                    <h3 className="truncate font-bold text-slate-100 group-hover:text-amber-300">
                      {book.title}
                    </h3>
                  </div>
                  <p className="mt-1 text-xs text-slate-400">
                    Page {book.currentPage} of {book.totalPages} · {book.artStyle} · {book.qualityMode}
                  </p>
                </div>
                <button
                  onClick={(e) => void handleDeleteLocal(e, book.id)}
                  className="rounded-lg p-2 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                  title="Remove local cache"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};