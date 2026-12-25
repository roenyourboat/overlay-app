import { getCloudflareContext } from "@opennextjs/cloudflare";
import { z } from "zod";
import { geminiModel, MODES, type Question, streamAnswer } from "@/lib/ai/gemini";
import { costUsd } from "@/lib/answer/pricing";
import { type AnswerRow, consumeQuota, DAILY_CAP, recordAnswer } from "@/lib/answer/quota";
import { type Device, findDevice } from "@/lib/device/auth";
import { tooMany } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

// The desktop app shows a nudge once this few answers are left.
const WARN_REMAINING = 25;

const Body = z
  .object({
    mode: z.enum(MODES).default("code"),
    text: z.string().max(20_000).optional(),
    // Base64, so about 1.9 MB of picture. A 1280px JPEG is far smaller.
    image: z.string().max(2_600_000).optional(),
    mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]).default("image/jpeg"),
  })
  .refine((b) => b.text || b.image, { message: "text or image required" });

const refuse = (status: number, error: string, headers?: HeadersInit) =>
  Response.json({ error }, { status, headers });

export async function POST(req: Request) {
  try {
    // A licence key is not accepted here, or one key would work on any number of computers.
    const token = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    const device = await findDevice(token, "access");
    if ("code" in device) return refuse(device.code, device.message);
    if (await tooMany("ANSWER_LIMITER", device.id)) {
      return refuse(429, "That's a lot of questions at once. Please wait a minute.", { "retry-after": "60" });
    }

    const body = Body.safeParse(await req.json().catch(() => null));
    if (!body.success) return refuse(400, body.error.issues[0].message);

    const remaining = await consumeQuota(device.licenseId);
    if (remaining < 0) {
      // The count starts again at midnight UTC.
      const wait = 86_400 - (Math.floor(Date.now() / 1000) % 86_400);
      return refuse(402, `daily limit of ${DAILY_CAP} answers reached`, { "retry-after": String(wait) });
    }

    return new Response(answerStream(req.signal, device, body.data, remaining), {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store, no-transform",
        "x-quota-remaining": String(remaining),
        ...(remaining <= WARN_REMAINING && { "x-quota-warning": "low" }),
      },
    });
  } catch (err) {
    console.error(err);
    return refuse(503, "Answers aren't available right now. Please try again.");
  }
}

// Sends {t: text} for each piece, {e: message} if it fails, then {done: true, ...}, where
// `cut` means the answer is incomplete, usually because it reached the length limit.
function answerStream(gone: AbortSignal, device: Device, question: Question, remaining: number) {
  // Set once the customer leaves. Cloudflare reports that on the request (the
  // enable_request_signal flag in wrangler.jsonc), Node by cancelling the stream.
  const left = new AbortController();
  gone.addEventListener("abort", () => left.abort());
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const work = run(controller);
      // Cloudflare drops unfinished work once the customer leaves, and the cost still has
      // to be saved, so ask it to wait. There is no Cloudflare in tests or next dev.
      try {
        getCloudflareContext().ctx.waitUntil(work);
      } catch {}
    },
    cancel: () => left.abort(),
  });

  async function run(controller: ReadableStreamDefaultController<Uint8Array>) {
    const encoder = new TextEncoder();
    const send = (data: object) => {
      if (!left.signal.aborted) controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
    };

    const startedAt = Date.now();
    let firstTokenMs: number | null = null;
    let tokens = { inputTokens: 0, outputTokens: 0 };
    let status: AnswerRow["status"] = "ok";
    let error: string | null = null;
    try {
      for await (const piece of streamAnswer(question, left.signal)) {
        if ("text" in piece) {
          firstTokenMs ??= Date.now() - startedAt;
          send({ t: piece.text });
        } else if ("finish" in piece) {
          if (piece.finish !== "STOP") {
            status = "cut";
            error = piece.finish;
          }
        } else {
          tokens = piece;
        }
      }
    } catch (err) {
      if (left.signal.aborted) {
        status = "stopped";
      } else {
        console.error(err);
        status = "error";
        error = (err as Error).message.slice(0, 200);
        send({ e: "Couldn't get an answer. Please try again in a minute." });
      }
    }

    const ms = Date.now() - startedAt;
    send({ done: true, cut: status === "cut", ms, ttft: firstTokenMs, remaining });
    await recordAnswer({
      license_id: device.licenseId,
      device_id: device.id,
      model: geminiModel(),
      mode: question.mode,
      status,
      error,
      latency_ms: ms,
      first_token_ms: firstTokenMs,
      input_tokens: tokens.inputTokens,
      output_tokens: tokens.outputTokens,
      cost_usd: costUsd(tokens.inputTokens, tokens.outputTokens),
      image_bytes: question.image ? Math.floor((question.image.length * 3) / 4) : null,
    }).catch((err) => console.error("answer not recorded:", err));
    if (!left.signal.aborted) controller.close();
  }
}
