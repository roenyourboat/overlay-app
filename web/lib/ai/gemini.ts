const BASE = "https://generativelanguage.googleapis.com/v1beta/models";

export const geminiModel = () => process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

export const MODES = ["code", "math", "writing", "choice", "summarize", "solve"] as const;
export type Mode = (typeof MODES)[number];

const SYSTEM: Record<Mode, string> = {
  code: "You read a screenshot of a coding problem. Answer with working code, then at most three short lines of explanation. No preamble. If the screenshot is unclear, say what you cannot read in one line.",
  math: "You read a screenshot of a maths or physics problem. Give the final answer on the first line, then the working in at most six lines.",
  writing:
    "You read a screenshot of a writing or comprehension task. Give the finished answer only, in the voice the task implies, at most 120 words.",
  choice:
    "You read a screenshot of a multiple-choice question. Reply with the option letter and its text on the first line, then one sentence of justification.",
  summarize: "You read a screenshot. Summarise the useful content in at most five bullets. No preamble.",
  // The desktop app asks for the first working between marks, and leaves it out of the panel.
  solve:
    "You read a screenshot of a maths or physics problem. Work it out first, then give the final answer, then the working in at most six lines.",
};

export type Question = { mode: Mode; text?: string; image?: string; mimeType: string };
export type Piece = { text: string } | { inputTokens: number; outputTokens: number } | { finish: string };

// The parts of Google's stream messages that are used here.
type Message = {
  error?: { code?: number };
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
};

// A failure that asking again straight away would only repeat, like a used-up limit.
class Final extends Error {}

// Google's 5xx errors, like being overloaded, often pass quickly. Its 4xx errors don't.
const failure = (code = 500) => new (code < 500 ? Final : Error)(`google ${code}`);

// Google asks for a short wait before trying again.
const RETRY_AFTER_MS = 500;
// Google usually starts in about 1.2 seconds. When it takes longer than this, a second request
// is likely to overtake the first.
const SLOW_AFTER_MS = 2500;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Whether a reply has got past its working, which the app leaves out. Matches answer_in in
// desktop/src-tauri/src/answer.rs.
function hasAnswer(reply: string): boolean {
  const text = reply.trimStart();
  return text.startsWith("<work>") ? /<\/work>\s*\S/.test(text) : !"<work>".startsWith(text);
}

// Asks Google once and reads as far as the start of the answer, holding any working back.
function ask(q: Question, signal: AbortSignal) {
  const stop = new AbortController();
  const pieces = askGoogle(q, AbortSignal.any([signal, stop.signal]));
  const tokens = { inputTokens: 0, outputTokens: 0 };
  let hear = () => {};
  // Settles once Google has sent any text or failed.
  const heard = new Promise<void>((resolve) => (hear = resolve));

  const read = async () => {
    let held = "";
    while (true) {
      const piece: Piece = (await pieces.next()).value;
      if ("inputTokens" in piece) {
        Object.assign(tokens, piece);
      } else if ("text" in piece) {
        hear();
        held += piece.text;
        if (hasAnswer(held)) return held;
      } else {
        // No answer for no given reason may not happen again. A blocked picture will.
        throw new (["STOP", "unknown"].includes(piece.finish) ? Error : Final)(`no answer: ${piece.finish}`);
      }
    }
  };
  return { text: read().finally(hear), heard, pieces, tokens, stop: () => stop.abort() };
}

// Yields the answer piece by piece, with running token totals in between, then why Google
// stopped: "STOP" for a whole answer, anything else (like "MAX_TOKENS") for part of one.
// Asks Google a second time if it fails before the answer starts, unless that can't help, or
// if it is slow to say anything. Whichever answer starts first is used and the other stopped,
// so the customer only ever sees one.
// Throws if there is still no answer, and stops Google when `signal` aborts.
export async function* streamAnswer(q: Question, signal: AbortSignal): AsyncGenerator<Piece> {
  const first = ask(q, signal);
  const requests = [first];
  const total = () => ({
    inputTokens: requests.reduce((sum, r) => sum + r.tokens.inputTokens, 0),
    outputTokens: requests.reduce((sum, r) => sum + r.tokens.outputTokens, 0),
  });
  const again = async () => {
    const slow = await Promise.race([first.heard.then(() => false), sleep(SLOW_AFTER_MS).then(() => true)]);
    if (slow) {
      console.error("asking google again after: no reply yet");
    } else {
      try {
        await first.text;
        return first;
      } catch (err) {
        if (signal.aborted || err instanceof Final) throw err;
        console.error("asking google again after:", (err as Error).message);
      }
      await sleep(RETRY_AFTER_MS);
    }
    signal.throwIfAborted();
    const second = ask(q, signal);
    requests.push(second);
    await second.text;
    return second;
  };

  let winner;
  try {
    winner = await Promise.any([first.text.then(() => first), again()]);
  } catch (err) {
    yield total();
    throw (err as AggregateError).errors.at(-1);
  }
  for (const request of requests) if (request !== winner) request.stop();
  yield total();
  yield { text: await winner.text };
  for await (const piece of winner.pieces) {
    if ("inputTokens" in piece) {
      Object.assign(winner.tokens, piece);
      yield total();
    } else {
      yield piece;
    }
  }
}

// One request to Google, passed on as it comes.
async function* askGoogle(q: Question, signal: AbortSignal): AsyncGenerator<Piece> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Final("GEMINI_API_KEY missing");

  const parts: object[] = [];
  if (q.text) parts.push({ text: q.text });
  if (q.image) parts.push({ inlineData: { mimeType: q.mimeType, data: q.image } });

  const res = await fetch(`${BASE}/${geminiModel()}:streamGenerateContent?alt=sse`, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM[q.mode] }] },
      contents: [{ role: "user", parts }],
      // Room for the working as well as the answer.
      generationConfig: { maxOutputTokens: 2048 },
    }),
  });
  if (!res.ok || !res.body) {
    console.error("google", res.status, (await res.text()).slice(0, 500));
    throw failure(res.status);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let reason = "unknown";
  try {
    while (true) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      buffer += done ? "\n" : decoder.decode(value, { stream: true });

      // Each message is one "data:" line. Splitting on lines works for CRLF and LF alike;
      // the last piece may be half a line, so it waits for the next read.
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const msg = JSON.parse(line.slice(5)) as Message;
        if (msg.error) throw failure(msg.error.code);

        // Thinking is billed as output but counted separately.
        const u = msg.usageMetadata;
        if (u) {
          yield {
            inputTokens: u.promptTokenCount ?? 0,
            outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
          };
        }
        const candidate = msg.candidates?.[0];
        reason = candidate?.finishReason ?? msg.promptFeedback?.blockReason ?? reason;
        const text = candidate?.content?.parts?.map((p) => p.text ?? "").join("");
        if (text) yield { text };
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  yield { finish: reason };
}
