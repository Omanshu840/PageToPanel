import React, { useEffect, useState } from "react";
import { Cloud, CloudOff, Database, HardDrive, Key, RefreshCw, Trash2, X, Zap } from "lucide-react";
import type { BookRecord, QuotaSnapshot } from "../types";
import { getSettings, saveByoCredentials } from "../lib/db";
import {
  fetchCloudQuotaStats,
  getCurrentUser,
  isCloudPaused,
  isSupabaseConfigured,
  pruneCloudImagesForBook,
  signInWithEmail,
  signOutCloud,
  signUpWithEmail,
} from "../lib/supabase";
import { generationQueue } from "../lib/queue";

const DAILY_NEURON_LIMIT = 10_000;
const SUPABASE_STORAGE_LIMIT = 1024 * 1024 * 1024; // 1 GB
const SUPABASE_DB_LIMIT = 500 * 1024 * 1024; // 500 MB
const SUPABASE_EGRESS_LIMIT = 5 * 1024 * 1024 * 1024; // 5 GB uncached

function getUtcResetCountdown(): string {
  const now = new Date();
  const nextMidnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0,
    0,
    0
  );
  const diffSec = Math.max(0, Math.floor((nextMidnight - now.getTime()) / 1000));
  const h = Math.floor(diffSec / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  return `${h}h ${m}m`;
}

function formatMB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function barColor(ratio: number): string {
  if (ratio >= 0.9) return "bg-rose-500";
  if (ratio >= 0.7) return "bg-amber-400";
  return "bg-emerald-400";
}

interface QuotaDrawerProps {
  activeBook: BookRecord | null;
  books: BookRecord[];
  onCloudAuthChange: () => void;
}

export const QuotaDrawer: React.FC<QuotaDrawerProps> = ({
  activeBook,
  books,
  onCloudAuthChange,
}) => {
  const [open, setOpen] = useState(false);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authMsg, setAuthMsg] = useState<string | null>(null);

  const [byoAccount, setByoAccount] = useState("");
  const [byoToken, setByoToken] = useState("");
  const [byoSaved, setByoSaved] = useState(false);

  const [snapshot, setSnapshot] = useState<QuotaSnapshot>({
    dailyNeuronsUsed: 0,
    dailyNeuronLimit: DAILY_NEURON_LIMIT,
    estPagesLeft: 100,
    supabaseStorageBytes: 0,
    supabaseStorageLimitBytes: SUPABASE_STORAGE_LIMIT,
    supabaseDbBytes: 0,
    supabaseDbLimitBytes: SUPABASE_DB_LIMIT,
    monthlyEgressBytes: 0,
    monthlyEgressLimitBytes: SUPABASE_EGRESS_LIMIT,
    resetCountdown: getUtcResetCountdown(),
    cloudStatus: isSupabaseConfigured ? "connected" : "disabled",
  });

  const refreshStats = async () => {
    const settings = await getSettings();
    setByoAccount(settings.byoAccountId);
    setByoToken(settings.byoApiToken);

    const user = await getCurrentUser();
    setUserEmail(user?.email ?? null);

    const cloud = user ? await fetchCloudQuotaStats() : null;
    const neuronsUsed = Math.max(settings.dailyNeuronEstimate, cloud?.todayNeurons || 0);

    // 1 LLM prompt call (~20 neurons) + 1 single full-page image call
    const imageNeurons =
      activeBook?.qualityMode === "high"
        ? 280
        : activeBook?.qualityMode === "standard"
        ? 135
        : 75;
    const avgPerPage = 20 + imageNeurons;
    const remaining = Math.max(0, DAILY_NEURON_LIMIT - neuronsUsed);

    setSnapshot({
      dailyNeuronsUsed: neuronsUsed,
      dailyNeuronLimit: DAILY_NEURON_LIMIT,
      estPagesLeft: Math.floor(remaining / avgPerPage),
      supabaseStorageBytes: cloud?.storageBytes || 0,
      supabaseStorageLimitBytes: SUPABASE_STORAGE_LIMIT,
      supabaseDbBytes: cloud?.dbBytes || 0,
      supabaseDbLimitBytes: SUPABASE_DB_LIMIT,
      monthlyEgressBytes: settings.monthlyEgressBytes,
      monthlyEgressLimitBytes: SUPABASE_EGRESS_LIMIT,
      resetCountdown: getUtcResetCountdown(),
      cloudStatus: !isSupabaseConfigured
        ? "disabled"
        : isCloudPaused()
        ? "paused_fallback"
        : "connected",
    });
  };

  useEffect(() => {
    void refreshStats();
    const timer = setInterval(() => void refreshStats(), 15_000);
    return () => clearInterval(timer);
  }, [activeBook?.id, activeBook?.qualityMode, open]);

  const neuronRatio = Math.min(1, snapshot.dailyNeuronsUsed / snapshot.dailyNeuronLimit);
  const storageRatio = Math.min(1, snapshot.supabaseStorageBytes / snapshot.supabaseStorageLimitBytes);
  const dbRatio = Math.min(1, snapshot.supabaseDbBytes / snapshot.supabaseDbLimitBytes);
  const egressRatio = Math.min(1, snapshot.monthlyEgressBytes / snapshot.monthlyEgressLimitBytes);
  const neuronsLeft = Math.max(0, snapshot.dailyNeuronLimit - snapshot.dailyNeuronsUsed);

  const handleSaveByo = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveByoCredentials(byoAccount, byoToken);
    setByoSaved(true);
    generationQueue.resumeAfterQuotaReset();
    setTimeout(() => setByoSaved(false), 2500);
  };

  const handleAuth = async (mode: "signin" | "signup") => {
    setAuthMsg(null);
    const err =
      mode === "signin"
        ? await signInWithEmail(authEmail, authPassword)
        : await signUpWithEmail(authEmail, authPassword);
    if (err) {
      setAuthMsg(err);
    } else {
      setAuthMsg(
        mode === "signup"
          ? "Account created! Check email if confirmation is enabled."
          : "Signed in."
      );
      onCloudAuthChange();
      void refreshStats();
    }
  };

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="flex min-h-[40px] items-center gap-2 rounded-full border border-slate-700 bg-slate-900/90 px-3 py-1.5 text-xs font-medium text-slate-100 transition hover:border-amber-400"
        title="View AI & Supabase Free-Tier Limits"
      >
        <Zap className={`h-3.5 w-3.5 ${neuronRatio >= 0.9 ? "text-rose-400" : "text-amber-400"}`} />
        <span>{neuronsLeft.toLocaleString()} left</span>
        <span className="hidden text-slate-400 sm:inline">· ~{snapshot.estPagesLeft}p</span>
        {snapshot.cloudStatus === "paused_fallback" ? (
          <CloudOff className="h-3.5 w-3.5 text-amber-400" />
        ) : userEmail ? (
          <span className="hidden items-center gap-1 text-emerald-400 md:inline-flex">
            <Cloud className="h-3.5 w-3.5" />
            {Math.round(storageRatio * 100)}%
          </span>
        ) : null}
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-sm">
          <div className="h-full w-full max-w-md overflow-y-auto border-l border-slate-800 bg-slate-950 p-5 text-slate-100 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h2 className="text-lg font-bold tracking-tight">Limits, Quotas & Sync</h2>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => void refreshStats()}
                  className="rounded-lg p-2 hover:bg-slate-800"
                  aria-label="Refresh limits"
                >
                  <RefreshCw className="h-4 w-4" />
                </button>
                <button
                  onClick={() => setOpen(false)}
                  className="rounded-lg p-2 hover:bg-slate-800"
                  aria-label="Close drawer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            {snapshot.cloudStatus === "paused_fallback" && (
              <div className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
                Cloud sync paused — reading and caching safely from local device IndexedDB.
              </div>
            )}

            {/* Cloudflare AI Daily Quota */}
            <section className="mt-5 space-y-2 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
              <div className="flex items-center justify-between text-sm font-semibold">
                <span className="flex items-center gap-1.5">
                  <Zap className="h-4 w-4 text-amber-400" /> Cloudflare Workers AI
                </span>
                <span className="text-xs text-slate-400">Resets in {snapshot.resetCountdown}</span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full transition-all ${barColor(neuronRatio)}`}
                  style={{ width: `${Math.round(neuronRatio * 100)}%` }}
                />
              </div>
              <div className="flex justify-between text-xs text-slate-300">
                <span>
                  {snapshot.dailyNeuronsUsed.toLocaleString()} / {snapshot.dailyNeuronLimit.toLocaleString()} Neurons (est.)
                </span>
                <span className="font-semibold text-amber-300">
                  ~{snapshot.estPagesLeft} pages left today
                </span>
              </div>
            </section>

            {/* Supabase Free-Tier Quotas */}
            <section className="mt-4 space-y-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
              <div className="flex items-center justify-between text-sm font-semibold">
                <span className="flex items-center gap-1.5">
                  <HardDrive className="h-4 w-4 text-sky-400" /> Supabase Free Tier
                </span>
                <span className="text-xs text-slate-400">
                  {userEmail ? "Synced" : isSupabaseConfigured ? "Signed out" : "Not configured"}
                </span>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>Comic Page Storage (WebP)</span>
                  <span>{formatMB(snapshot.supabaseStorageBytes)} / 1,024 MB</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className={`h-full ${barColor(storageRatio)}`}
                    style={{ width: `${Math.round(storageRatio * 100)}%` }}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="flex items-center gap-1">
                    <Database className="h-3 w-3" /> Postgres Database
                  </span>
                  <span>{formatMB(snapshot.supabaseDbBytes)} / 500 MB</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className={`h-full ${barColor(dbRatio)}`}
                    style={{ width: `${Math.round(dbRatio * 100)}%` }}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>Est. Monthly Egress</span>
                  <span>{formatMB(snapshot.monthlyEgressBytes)} / 5,120 MB</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className={`h-full ${barColor(egressRatio)}`}
                    style={{ width: `${Math.round(egressRatio * 100)}%` }}
                  />
                </div>
              </div>

              {isSupabaseConfigured && (
                <div className="border-t border-slate-800 pt-3">
                  {userEmail ? (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="truncate text-emerald-300">{userEmail}</span>
                        <button
                          onClick={async () => {
                            await signOutCloud();
                            onCloudAuthChange();
                            void refreshStats();
                          }}
                          className="rounded border border-slate-700 px-2 py-1 hover:bg-slate-800"
                        >
                          Sign Out
                        </button>
                      </div>
                      {books.length > 0 && (
                        <div className="pt-1">
                          <p className="mb-1.5 text-xs font-medium text-slate-400">
                            Free Up Cloud Storage (keeps prompts & scripts)
                          </p>
                          <div className="space-y-1">
                            {books.map((b) => (
                              <div
                                key={b.id}
                                className="flex items-center justify-between rounded bg-slate-950 px-2.5 py-1.5 text-xs"
                              >
                                <span className="truncate pr-2">{b.title}</span>
                                <button
                                  onClick={async () => {
                                    await pruneCloudImagesForBook(b);
                                    void refreshStats();
                                  }}
                                  className="inline-flex shrink-0 items-center gap-1 text-rose-400 hover:text-rose-300"
                                >
                                  <Trash2 className="h-3.5 w-3.5" /> Prune
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-xs text-slate-400">
                        Sign in to persist comic pages across devices on Supabase free tier:
                      </p>
                      <input
                        type="email"
                        placeholder="Email"
                        value={authEmail}
                        onChange={(e) => setAuthEmail(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs"
                      />
                      <input
                        type="password"
                        placeholder="Password"
                        value={authPassword}
                        onChange={(e) => setAuthPassword(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs"
                      />
                      <div className="flex gap-2">
                        <button
                          onClick={() => void handleAuth("signin")}
                          className="flex-1 rounded-lg bg-sky-500 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                        >
                          Sign In
                        </button>
                        <button
                          onClick={() => void handleAuth("signup")}
                          className="flex-1 rounded-lg border border-slate-700 py-2 text-xs font-semibold hover:bg-slate-800"
                        >
                          Sign Up
                        </button>
                      </div>
                      {authMsg && <p className="text-xs text-amber-300">{authMsg}</p>}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* BYO Cloudflare Key */}
            <form
              onSubmit={(e) => void handleSaveByo(e)}
              className="mt-4 space-y-2.5 rounded-xl border border-slate-800 bg-slate-900/60 p-4"
            >
              <div className="flex items-center gap-1.5 text-sm font-semibold">
                <Key className="h-4 w-4 text-amber-400" /> BYO Cloudflare Key (Optional)
              </div>
              <p className="text-xs text-slate-400">
                Use your own free 10,000 Neurons/day. Stored locally in your browser only.
              </p>
              <input
                type="text"
                placeholder="Cloudflare Account ID"
                value={byoAccount}
                onChange={(e) => setByoAccount(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs"
              />
              <input
                type="password"
                placeholder="Cloudflare Workers AI API Token"
                value={byoToken}
                onChange={(e) => setByoToken(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs"
              />
              <button
                type="submit"
                className="w-full rounded-lg bg-amber-400 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300"
              >
                {byoSaved ? "Saved & Queue Resumed!" : "Save Personal Key"}
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
};