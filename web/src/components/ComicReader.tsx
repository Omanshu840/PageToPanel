import React, { useCallback, useEffect, useState } from "react";
import type { Block, BookRecord, PageRecord } from "../types";
import { db } from "../lib/db";
import { formatPage } from "../lib/format";
import { syncBookToCloud } from "../lib/supabase";

const INK = ["#9f1239", "#1d4ed8", "#166534", "#7e22ce", "#9a3412", "#0f766e"];
const ink = (name = "") => INK[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % INK.length];

function View({ b, right }: { b: Block; right: boolean }) {
  if (b.type === "heading") return <h2 className="pt-4 text-center text-2xl font-bold">{b.text}</h2>;
  if (b.type === "scene") return <p className="rounded-md bg-sky-100 px-4 py-3 italic text-sky-950">{b.text}</p>;
  if (b.type === "character")
    return <p className="border-y-2 border-double border-amber-700 py-3 text-amber-950">{b.text}</p>;
  if (b.type === "dialogue" || b.type === "thought")
    return (
      <div className={`flex flex-col ${right ? "items-end" : "items-start"}`}>
        <span className="mb-1 px-2 font-sans text-sm font-bold" style={{ color: ink(b.speaker) }}>{b.speaker}</span>
        <p
          className={`max-w-[85%] border-2 bg-white px-4 py-2 ${b.type === "thought" ? "rounded-[2rem] border-dashed italic" : `rounded-2xl ${right ? "rounded-tr-none" : "rounded-tl-none"}`}`}
          style={{ borderColor: ink(b.speaker) }}
        >
          {b.text}
        </p>
      </div>
    );
  return <p>{b.text}</p>;
}

export const ComicReader: React.FC<{ book: BookRecord; onBack: () => void }> = ({ book, onBack }) => {
  const [n, setN] = useState(book.currentPage);
  const [page, setPage] = useState<PageRecord>();
  const [error, setError] = useState("");
  const [size, setSize] = useState(18);

  const load = useCallback(async (isCurrent: () => boolean) => {
    setError("");
    setPage(undefined);
    const show = async () => {
      const p = await db.pages.get(`${book.id}:${n}`);
      if (isCurrent()) setPage(p);
      return p;
    };
    try {
      await show();
      await formatPage(book.id, n);
      const p = await db.pages.get(`${book.id}:${n}`);
      if (!p?.rawText) {
        if (isCurrent()) setError("This page has no text. It may be blank or scanned. If the book came from another device, add the PDF again.");
        return;
      }
      await show();
      for (const next of [n + 1, n + 2]) if (isCurrent()) await formatPage(book.id, next);
    } catch (e) {
      // Failures while reading ahead are retried when that page is opened.
      const p = await db.pages.get(`${book.id}:${n}`);
      if (isCurrent() && !p?.blocks) setError((e as Error).message);
    }
  }, [book.id, n]);

  useEffect(() => {
    let live = true;
    void load(() => live);
    const at = { currentPage: n, lastReadAt: Date.now() };
    void db.books.update(book.id, at).then(() => syncBookToCloud({ ...book, ...at }));
    window.scrollTo(0, 0);
    return () => { live = false; };
  }, [load]);

  const speakers = [...new Set(page?.blocks?.map((b) => b.speaker).filter(Boolean))];
  const btn = "rounded-lg border border-slate-600 px-4 py-2 disabled:opacity-40";

  return (
    <div className="mx-auto max-w-2xl px-3 py-4 pb-safe">
      <div className="mb-3 flex items-center justify-between gap-2 text-sm">
        <button className={btn} onClick={onBack}>Library</button>
        <span className="truncate">{book.title}</span>
        <span className="flex gap-1">
          <button className={btn} aria-label="Smaller text" onClick={() => setSize((s) => Math.max(14, s - 2))}>A−</button>
          <button className={btn} aria-label="Larger text" onClick={() => setSize((s) => Math.min(28, s + 2))}>A+</button>
        </span>
      </div>

      <article className="min-h-[60vh] space-y-4 rounded-xl bg-[#fbfbf7] px-5 py-7 font-serif leading-relaxed text-slate-900" style={{ fontSize: size }}>
        {page?.blocks
          ? page.blocks.map((b, i) => <View key={i} b={b} right={speakers.indexOf(b.speaker) % 2 === 1} />)
          : <p className="whitespace-pre-wrap">{page?.rawText}</p>}
        {!page?.blocks && !error && <p className="font-sans text-sm text-slate-500" role="status">Formatting this page…</p>}
        {error && (
          <div className="font-sans text-sm text-rose-700" role="alert">
            <p>{error}</p>
            {page?.rawText && <button className="mt-2 underline" onClick={() => void load(() => true)}>Try again</button>}
          </div>
        )}
      </article>

      <div className="mt-4 flex items-center justify-between">
        <button className={btn} disabled={n <= 1} onClick={() => setN(n - 1)}>Previous</button>
        <span className="text-sm">Page {n} of {book.totalPages}</span>
        <button className={btn} disabled={n >= book.totalPages} onClick={() => setN(n + 1)}>Next</button>
      </div>
    </div>
  );
};