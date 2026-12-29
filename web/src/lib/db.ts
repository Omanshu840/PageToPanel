import Dexie, { type Table } from "dexie";
import type { AppSettings, BookRecord, PageImageRecord, PageRecord } from "../types";

export function todayUTC(): string {
  return new Date().toISOString().slice(0, 10);
}

export function monthUTC(): string {
  return new Date().toISOString().slice(0, 7);
}

class PageToPanelDB extends Dexie {
  books!: Table<BookRecord, string>;
  pages!: Table<PageRecord, string>;
  pageImages!: Table<PageImageRecord, string>;
  settings!: Table<AppSettings, string>;

  constructor() {
    super("PageToPanelDB");
    this.version(1).stores({
      books: "id, fileHash, lastReadAt",
      pages: "id, bookId, [bookId+pageNumber], status",
      panels: "id, pageId, bookId, [bookId+pageNumber]",
      settings: "id",
    });
    this.version(2).stores({
      books: "id, fileHash, lastReadAt",
      pages: "id, bookId, [bookId+pageNumber], status",
      panels: null,
      pageImages: "id, bookId, [bookId+pageNumber]",
      settings: "id",
    });
  }
}

export const db = new PageToPanelDB();

export async function getSettings(): Promise<AppSettings> {
  const existing = await db.settings.get("singleton");
  const today = todayUTC();
  const month = monthUTC();

  if (!existing) {
    const fresh: AppSettings = {
      id: "singleton",
      byoAccountId: localStorage.getItem("ptp_byo_account") || "",
      byoApiToken: localStorage.getItem("ptp_byo_token") || "",
      dailyNeuronEstimate: 0,
      monthlyEgressBytes: 0,
      lastResetDateUTC: today,
      lastEgressMonthUTC: month,
    };
    await db.settings.put(fresh);
    return fresh;
  }

  let dirty = false;
  if (existing.lastResetDateUTC !== today) {
    existing.dailyNeuronEstimate = 0;
    existing.lastResetDateUTC = today;
    dirty = true;
  }
  if (existing.lastEgressMonthUTC !== month) {
    existing.monthlyEgressBytes = 0;
    existing.lastEgressMonthUTC = month;
    dirty = true;
  }
  if (dirty) {
    await db.settings.put(existing);
  }
  return existing;
}

export async function addLocalNeurons(neurons: number): Promise<number> {
  const s = await getSettings();
  const updated = s.dailyNeuronEstimate + Math.max(0, neurons);
  await db.settings.put({ ...s, dailyNeuronEstimate: updated });
  return updated;
}

export async function addLocalEgress(bytes: number): Promise<void> {
  const s = await getSettings();
  await db.settings.put({
    ...s,
    monthlyEgressBytes: s.monthlyEgressBytes + Math.max(0, bytes),
  });
}

export async function saveByoCredentials(accountId: string, apiToken: string): Promise<void> {
  localStorage.setItem("ptp_byo_account", accountId.trim());
  localStorage.setItem("ptp_byo_token", apiToken.trim());
  const s = await getSettings();
  await db.settings.put({
    ...s,
    byoAccountId: accountId.trim(),
    byoApiToken: apiToken.trim(),
  });
}