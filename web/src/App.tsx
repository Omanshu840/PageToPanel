import React, { useCallback, useEffect, useState } from "react";
import { BookMarked } from "lucide-react";
import type { BookRecord } from "./types";
import { db } from "./lib/db";
import { pullCloudBooksList } from "./lib/supabase";
import { BookUpload } from "./components/BookUpload";
import { ComicReader } from "./components/ComicReader";
import { QuotaDrawer } from "./components/QuotaDrawer";

export const App: React.FC = () => {
  const [books, setBooks] = useState<BookRecord[]>([]);
  const [activeBook, setActiveBook] = useState<BookRecord | null>(null);

  const loadBooks = useCallback(async () => {
    const all = await db.books.orderBy("lastReadAt").reverse().toArray();
    setBooks(all);
  }, []);

  useEffect(() => {
    void (async () => {
      await loadBooks();
      await pullCloudBooksList();
      await loadBooks();
    })();
  }, [loadBooks]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-slate-950/90 px-4 py-2.5 pt-safe backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between">
          <button
            onClick={() => setActiveBook(null)}
            className="flex items-center gap-2 text-left"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-400 text-slate-950 shadow-comic">
              <BookMarked className="h-5 w-5" />
            </div>
            <span className="text-base font-black tracking-tight">PageToPanel</span>
          </button>

          <QuotaDrawer
            activeBook={activeBook}
            books={books}
            onCloudAuthChange={() => {
              void pullCloudBooksList().then(loadBooks);
            }}
          />
        </div>
      </header>

      <main>
        {activeBook ? (
          <ComicReader
            book={activeBook}
            onBack={() => {
              setActiveBook(null);
              void loadBooks();
            }}
          />
        ) : (
          <BookUpload
            books={books}
            onOpenBook={(book) => setActiveBook(book)}
            onRefreshBooks={() => void loadBooks()}
          />
        )}
      </main>
    </div>
  );
};

export default App;