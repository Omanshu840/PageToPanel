export interface Env {
  AI: Ai;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-CF-Account-Id, X-CF-Api-Token",
  "Access-Control-Expose-Headers": "X-Neurons-Used",
};

const TEXT_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {}
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

async function runTextAI(
  env: Env,
  req: Request,
  model: string,
  input: Record<string, unknown>
): Promise<unknown> {
  const byoAccount = req.headers.get("X-CF-Account-Id")?.trim();
  const byoToken = req.headers.get("X-CF-Api-Token")?.trim();

  if (byoAccount && byoToken) {
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(byoAccount)}/ai/run/${model}`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${byoToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    });

    if (!res.ok) {
      const err = new Error(`Cloudflare BYO AI error (${res.status}): ${await res.text()}`);
      (err as Error & { status?: number }).status = res.status;
      throw err;
    }
    const payload = (await res.json()) as { result?: unknown };
    return payload.result ?? payload;
  }

  return await (
    env.AI as unknown as { run: (m: string, i: Record<string, unknown>) => Promise<unknown> }
  ).run(model, input);
}

function extractJsonObject(raw: string): Record<string, unknown> {
  const cleaned = raw
    .replace(/```json\s*/gi, "")
    .replace(/```\s*/g, "")
    .trim();
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first === -1 || last === -1 || last <= first) {
    throw new Error("No JSON object found in model output");
  }
  return JSON.parse(cleaned.slice(first, last + 1));
}

async function handleFormat(req: Request, env: Env): Promise<Response> {
  const body = (await req.json()) as { units?: string[]; characters?: string[] };
  const units = body.units ?? [];
  if (!units.length || units.length > 60) return jsonResponse({ error: "Send 1-60 units" }, 400);

  const system = [
    "You label numbered pieces of a book so an app can format them. Never rewrite the text.",
    "Types: heading (chapter or section title), dialogue (words spoken aloud), thought (a character's inner words),",
    "scene (describes a place or atmosphere), character (describes a person's looks or nature), narration (everything else).",
    "For dialogue and thought, give the speaker's name from context, or Unknown. A quoted title or term is narration.",
    'Return only JSON: {"labels":[{"i":0,"type":"narration","speaker":""}]} with one entry per piece.',
  ].join(" ");

  const ai = (await runTextAI(env, req, TEXT_MODEL, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: `Known characters: ${(body.characters ?? []).join(", ") || "none"}\n\n` + units.map((u, i) => `[${i}] ${u}`).join("\n") },
    ],
    max_tokens: 2500,
    temperature: 0.1,
    response_format: { type: "json_object" },
  })) as { response?: unknown; choices?: Array<{ message?: { content?: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };

  const out = ai.response ?? ai.choices?.[0]?.message?.content ?? "";
  const parsed = typeof out === "string" ? extractJsonObject(out) : out;
  const neurons = Math.max(1, Math.round(((ai.usage?.prompt_tokens ?? 1500) * 0.27 + (ai.usage?.completion_tokens ?? 900) * 0.85) / 11));
  return jsonResponse(parsed, 200, { "X-Neurons-Used": String(neurons) });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);

    try {
      if (request.method === "GET" && url.pathname === "/api/health") {
        return jsonResponse({
          ok: true,
          textModel: TEXT_MODEL,
        });
      }

      if (request.method === "POST" && url.pathname === "/api/format") {
        return await handleFormat(request, env);
      }

      return jsonResponse({ error: "Not found" }, 404);
    } catch (err) {
      const error = err as Error & { status?: number };
      const msg = error?.message || "Internal Worker error";
      const isQuota = error?.status === 429 || /429|quota|neuron|rate limit/i.test(msg);
      return jsonResponse(
        { error: msg, quotaExceeded: isQuota },
        isQuota ? 429 : error?.status || 500
      );
    }
  },
};