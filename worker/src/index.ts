export interface Env {
  AI: Ai;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-CF-Account-Id, X-CF-Api-Token",
  "Access-Control-Expose-Headers": "X-Neurons-Used, X-Model-Used",
};

const TEXT_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";

// FLUX.2 models support explicit portrait dimensions (768x1024) via multipart/form-data
const IMAGE_MODES: Record<
  string,
  { id: string; steps?: number; estNeurons: number }
> = {
  economy: {
    id: "@cf/black-forest-labs/flux-2-klein-4b",
    estNeurons: 75, // fixed 4-step distilled model
  },
  standard: {
    id: "@cf/black-forest-labs/flux-2-klein-9b",
    estNeurons: 135, // fixed 4-step distilled 9B model
  },
  high: {
    id: "@cf/black-forest-labs/flux-2-dev",
    steps: 20,
    estNeurons: 280,
  },
};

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

async function runFlux2Multipart(
  env: Env,
  req: Request,
  model: string,
  form: FormData
): Promise<unknown> {
  const byoAccount = req.headers.get("X-CF-Account-Id")?.trim();
  const byoToken = req.headers.get("X-CF-Api-Token")?.trim();

  if (byoAccount && byoToken) {
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(byoAccount)}/ai/run/${model}`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${byoToken}` },
      body: form,
    });

    if (!res.ok) {
      const err = new Error(`Cloudflare BYO Image error (${res.status}): ${await res.text()}`);
      (err as Error & { status?: number }).status = res.status;
      throw err;
    }

    const ct = res.headers.get("Content-Type") || "";
    if (!ct.includes("application/json")) {
      return new Uint8Array(await res.arrayBuffer());
    }
    const payload = (await res.json()) as { result?: unknown };
    return payload.result ?? payload;
  }

  // Workers AI binding requires serialized multipart stream + contentType header
  const formResponse = new Response(form);
  const contentType = formResponse.headers.get("content-type") || "multipart/form-data";

  return await (
    env.AI as unknown as {
      run: (
        m: string,
        i: { multipart: { body: ReadableStream | null; contentType: string } }
      ) => Promise<unknown>;
    }
  ).run(model, {
    multipart: {
      body: formResponse.body,
      contentType,
    },
  });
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

function base64ToUint8Array(base64: string): Uint8Array {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function handleScript(req: Request, env: Env): Promise<Response> {
  const body = (await req.json()) as {
    pageNumber?: number;
    text?: string;
    storyBible?: string;
    artStyle?: string;
    strictRetry?: boolean;
  };

  const pageNumber = body.pageNumber ?? 1;
  const rawText = (body.text ?? "").trim().slice(0, 4000);
  const storyBible = (body.storyBible ?? "").trim().slice(0, 600);
  const artStyle = body.artStyle || "Graphic Novel";

  if (!rawText) {
    return jsonResponse({ error: "Missing page text" }, 400);
  }

  const systemPrompt = [
    "You are an expert comic book art director.",
    "Adapt the provided book page into a SINGLE FULL COMIC BOOK PAGE image prompt as STRICT VALID JSON ONLY (no markdown).",
    "Do NOT force a fixed panel count — describe the natural story beats in sequence so the image generator composes an authentic full-page comic layout with dynamic panel framing, crisp black borders, white gutters, expressive camera angles, and short readable speech bubbles or narration captions where helpful.",
    "Keep any quoted speech bubble text very short (<= 10 words per bubble) so the image model renders lettering legibly.",
    "Schema:",
    '{"page":1,"page_prompt":"Detailed full-page comic book illustration prompt describing style, visual sequence, characters, lighting, layout flow, and concise speech bubbles/captions","transcript":[{"type":"caption|dialogue","speaker":"Narrator or Name","text":"Clean readable line"}],"story_bible_update":"Concise <=120 word visual summary of recurring characters and settings"}',
  ].join(" ");

  const userPrompt = [
    `Page Number: ${pageNumber}`,
    `Art Style: ${artStyle}`,
    storyBible ? `Existing Story Bible: ${storyBible}` : "Existing Story Bible: None yet.",
    body.strictRetry ? "IMPORTANT: Return ONLY valid parseable JSON matching the schema." : "",
    "Book Page Text:",
    rawText,
  ]
    .filter(Boolean)
    .join("\n\n");

  const aiResult = (await runTextAI(env, req, TEXT_MODEL, {
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    max_tokens: 900,
    temperature: body.strictRetry ? 0.15 : 0.45,
    response_format: { type: "json_object" },
  })) as {
    response?: string | Record<string, unknown>;
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };

  let parsed: Record<string, unknown>;
  if (
    aiResult &&
    typeof aiResult === "object" &&
    aiResult.response &&
    typeof aiResult.response === "object"
  ) {
    parsed = aiResult.response;
  } else {
    const textOutput =
      typeof aiResult === "string"
        ? aiResult
        : typeof aiResult?.response === "string"
        ? aiResult.response
        : aiResult?.choices?.[0]?.message?.content ?? "";
    parsed = extractJsonObject(textOutput);
  }

  // Approximate Neurons using Llama 4 Scout pricing ($0.27/M input, $0.85/M output; $0.011 per 1K Neurons)
  const inTokens = aiResult?.usage?.prompt_tokens ?? Math.ceil((rawText.length + 700) / 4);
  const outTokens = aiResult?.usage?.completion_tokens ?? 450;
  const estNeurons = Math.max(
    15,
    Math.round(((inTokens * 0.27 + outTokens * 0.85) / 1_000_000) / 0.000011)
  );

  return jsonResponse(parsed, 200, {
    "X-Neurons-Used": String(estNeurons),
    "X-Model-Used": TEXT_MODEL,
  });
}

async function handlePageImage(req: Request, env: Env): Promise<Response> {
  const body = (await req.json()) as {
    prompt?: string;
    width?: number;
    height?: number;
    qualityMode?: string;
  };

  const prompt = (body.prompt ?? "").trim();
  if (!prompt) {
    return jsonResponse({ error: "Missing page image prompt" }, 400);
  }

  const modeKey = body.qualityMode && IMAGE_MODES[body.qualityMode] ? body.qualityMode : "economy";
  const modelCfg = IMAGE_MODES[modeKey];
  const width = Math.min(1024, Math.max(512, Number(body.width || 768)));
  const height = Math.min(1344, Math.max(640, Number(body.height || 1024)));

  const form = new FormData();
  form.append("prompt", prompt);
  form.append("width", String(width));
  form.append("height", String(height));
  if (modelCfg.steps) {
    form.append("steps", String(modelCfg.steps));
  }

  const aiResult = await runFlux2Multipart(env, req, modelCfg.id, form);

  let binary: Uint8Array;
  let contentType = "image/jpeg";

  if (aiResult instanceof Uint8Array) {
    binary = aiResult;
    contentType = "image/png";
  } else if (aiResult instanceof ReadableStream) {
    binary = new Uint8Array(await new Response(aiResult).arrayBuffer());
    contentType = "image/png";
  } else if (aiResult && typeof aiResult === "object" && "image" in aiResult) {
    binary = base64ToUint8Array((aiResult as { image: string }).image);
    contentType = "image/jpeg";
  } else {
    return jsonResponse({ error: "Unexpected image format from Workers AI" }, 502);
  }

  return new Response(binary, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
      "X-Neurons-Used": String(modelCfg.estNeurons),
      "X-Model-Used": modelCfg.id,
      ...CORS_HEADERS,
    },
  });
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
          imageModes: Object.keys(IMAGE_MODES),
        });
      }

      if (request.method === "POST" && url.pathname === "/api/script") {
        return await handleScript(request, env);
      }

      if (request.method === "POST" && url.pathname === "/api/page-image") {
        return await handlePageImage(request, env);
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