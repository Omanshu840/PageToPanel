export type QualityMode = "economy" | "standard" | "high";

export type ArtStyle =
  | "Graphic Novel"
  | "Manga B&W"
  | "Watercolor Storybook"
  | "Retro Comic";

export type PageStatus =
  | "idle"
  | "queued"
  | "scripting"
  | "imaging"
  | "ready"
  | "error";

export interface TranscriptLine {
  type: "caption" | "dialogue";
  speaker?: string;
  text: string;
}

export interface ComicPageDirection {
  page: number;
  page_prompt: string;
  transcript?: TranscriptLine[];
  story_bible_update?: string;
}

export interface BookRecord {
  id: string; // fileHash locally
  cloudId?: string; // Supabase UUID
  fileHash: string;
  title: string;
  totalPages: number;
  currentPage: number;
  artStyle: ArtStyle;
  qualityMode: QualityMode;
  storyBible: string;
  createdAt: number;
  lastReadAt: number;
}

export interface PageRecord {
  id: string; // `${bookId}:${pageNumber}`
  bookId: string;
  pageNumber: number;
  rawText: string;
  blocks?: Block[];
  status: PageStatus;
  isBlank?: boolean;
  pagePrompt?: string;
  transcript?: TranscriptLine[];
  storagePath?: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  neuronsUsed?: number;
  errorMsg?: string;
  retryCount: number;
  generatedAt?: number;
}

export interface PageImageRecord {
  id: string; // `${bookId}:${pageNumber}` (matches PageRecord.id)
  bookId: string;
  pageNumber: number;
  imageBlob: Blob;
  sizeBytes: number;
  width: number;
  height: number;
}

export interface AppSettings {
  id: "singleton";
  byoAccountId: string;
  byoApiToken: string;
  dailyNeuronEstimate: number;
  monthlyEgressBytes: number;
  lastResetDateUTC: string;
  lastEgressMonthUTC: string;
}

export interface QuotaSnapshot {
  dailyNeuronsUsed: number;
  dailyNeuronLimit: number;
  estPagesLeft: number;
  supabaseStorageBytes: number;
  supabaseStorageLimitBytes: number;
  supabaseDbBytes: number;
  supabaseDbLimitBytes: number;
  monthlyEgressBytes: number;
  monthlyEgressLimitBytes: number;
  resetCountdown: string;
  cloudStatus: "disabled" | "connected" | "paused_fallback";
}
export type BlockType = "heading" | "dialogue" | "thought" | "scene" | "character" | "narration";
export interface Block { type: BlockType; text: string; speaker?: string; }