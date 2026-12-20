import { ApiError, GoogleGenAI } from "@google/genai";
import type { StepOutput } from "@/lib/chain-lab";
import type { ModelImage } from "./fetch-image";

/** Used when no models are active in the database. */
export const DEFAULT_MODELS = ["gemini-3.5-flash", "gemini-3.8-flash", "gemini-3.5-flash-lite"];

export class StepError extends Error {
  constructor(
    message: string,
    /** Safe to show in the UI. */
    readonly userMessage: string,
  ) {
    super(message);
  }
}

/**
 * Builds what a step sends to the model from its plain-English instructions.
 * Chaining is automatic: every step after the first gets the previous step's
 * result, and the last step writes the captions. Older prompts that still use
 * {{previous}} (or a variant like {{previous.text}}) or {{step N}} keep working.
 */
export function buildPrompt(
  instructions: string,
  {
    position,
    seesImage,
    previous,
    outputs,
    output,
    captionCount,
  }: {
    position: number;
    seesImage: boolean;
    previous: { name: string; text: string } | null;
    outputs: Map<number, string>;
    output: StepOutput;
    captionCount: number;
  },
) {
  // Older prompts may name earlier results with {{previous}}, {{previous.text}}, or
  // {{step N}}: those become plain references, and the results are attached below.
  const referenced = new Set<number>();
  const task = instructions
    .replace(/\{\{\s*previous[^}]*\}\}/gi, "the previous step's result")
    .replace(/\{\{\s*step\s*(\d+)\s*\}\}/gi, (_, n: string) => {
      referenced.add(Number(n));
      return `step ${n}'s result`;
    })
    .replace(/\{\{[^}]*\}\}/g, "")
    .trim();

  const parts: string[] = [];
  for (const n of [...referenced].sort((a, b) => a - b)) {
    if (n < position - 1 && outputs.has(n)) parts.push(`Step ${n}'s result:\n<<<\n${outputs.get(n)}\n>>>`);
  }
  if (previous) {
    parts.push(`The previous step ("${previous.name}") produced this:\n<<<\n${previous.text}\n>>>`);
  }
  if (seesImage) parts.push("The photo is attached.");
  parts.push(`Your task: ${task}`);
  parts.push(
    output === "captions"
      ? `Write exactly ${captionCount} caption${captionCount === 1 ? "" : "s"} for the photo. Each is one short line (under 120 characters) that works on its own: no numbering, hashtags, or surrounding quotation marks.`
      : "Reply in plain text. Don't use Markdown (no **, #, or bullet symbols).",
  );
  return parts.join("\n\n");
}

function captionSchema(count: number) {
  return {
    type: "object",
    properties: {
      captions: {
        type: "array",
        items: { type: "string" },
        minItems: count,
        maxItems: count,
      },
    },
    required: ["captions"],
  };
}

function parseCaptions(raw: string | undefined, count: number) {
  try {
    const parsed = JSON.parse(raw ?? "") as { captions?: unknown };
    if (!Array.isArray(parsed.captions)) return [];
    return parsed.captions
      .filter((c): c is string => typeof c === "string")
      .map((c) => c.trim().replace(/^["“]|["”]$/g, ""))
      .filter(Boolean)
      .slice(0, count);
  } catch {
    return [];
  }
}

export type StepResult = {
  model: string;
  /** Free text, or the captions as a numbered list (what the next step receives). */
  text: string;
  captions: string[] | null;
  latencyMs: number;
};

/** How long one step may spend on model calls in total (the server action gets 120s). */
const STEP_BUDGET_MS = 90_000;
/** How long to wait on one model before trying the next one. */
const ATTEMPT_MS = 12_000;

function isTimeout(error: unknown) {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

/**
 * One step = one model call. Tries each model in order, moving on when one is
 * rate limited, overloaded, or too slow (a busy model can take 30s+ or fail
 * after 20s), so a step can't outlive the request.
 */
export async function runModelStep({
  models,
  prompt,
  image,
  output,
  captionCount,
}: {
  models: { api_model_id: string; temperature: number }[];
  prompt: string;
  image: ModelImage | null;
  output: StepOutput;
  captionCount: number;
}): Promise<StepResult> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new StepError("GEMINI_API_KEY is not set", "The model API key isn't configured on the server.");

  const ai = new GoogleGenAI({ apiKey });
  const parts = [
    ...(image ? [{ inlineData: { mimeType: image.mediaType, data: image.data } }] : []),
    { text: prompt },
  ];

  const deadline = Date.now() + STEP_BUDGET_MS;
  let lastError: unknown;
  for (const [i, { api_model_id: model, temperature }] of models.entries()) {
    const started = Date.now();
    const remaining = deadline - started;
    if (remaining < 3_000) break;
    // The last model gets whatever time is left; earlier ones get a fair slice.
    const timeout = i === models.length - 1 ? remaining : Math.min(ATTEMPT_MS, remaining);
    try {
      const response = await ai.models.generateContent({
        model,
        contents: [{ role: "user", parts }],
        config: {
          abortSignal: AbortSignal.timeout(timeout),
          temperature,
          ...(output === "captions"
            ? { responseMimeType: "application/json", responseJsonSchema: captionSchema(captionCount) }
            : {}),
        },
      });
      const latencyMs = Date.now() - started;

      if (response.promptFeedback?.blockReason) {
        throw new StepError(
          `prompt blocked: ${response.promptFeedback.blockReason}`,
          `The model refused this prompt (${response.promptFeedback.blockReason.toLowerCase()}).`,
        );
      }

      if (output === "captions") {
        const captions = parseCaptions(response.text, captionCount);
        if (captions.length === 0) {
          lastError = new Error(`${model} returned no captions`);
          continue;
        }
        return { model, text: captions.map((c, i) => `${i + 1}. ${c}`).join("\n"), captions, latencyMs };
      }

      const text = response.text?.trim();
      if (!text) {
        lastError = new Error(`${model} returned an empty response`);
        continue;
      }
      return { model, text, captions: null, latencyMs };
    } catch (error) {
      if (error instanceof StepError) throw error;
      lastError = error;
      if (isTimeout(error)) continue;
      if (error instanceof ApiError && (error.status === 429 || error.status >= 500)) continue;
      break;
    }
  }

  console.error("[run-step] all models failed", lastError);
  if (lastError instanceof ApiError && lastError.status === 429) {
    throw new StepError(String(lastError), "Gemini is rate limiting us. Wait a minute and run again.");
  }
  if (isTimeout(lastError) || (lastError instanceof ApiError && lastError.status >= 500)) {
    throw new StepError(String(lastError), "The models are busy right now. Try again in a minute.");
  }
  if (lastError instanceof ApiError && lastError.status === 404) {
    throw new StepError(String(lastError), "That model doesn't exist on the API. Pick another model for this step.");
  }
  throw new StepError(String(lastError), "The model call failed. Try again, or pick another model for this step.");
}
