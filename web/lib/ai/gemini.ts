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

// Yields the answer piece by piece, with running token totals in between, then why Google
// stopped: "STOP" for a whole answer, anything else (like "MAX_TOKENS") for part of one.
// Throws if Google fails or sends no text, and stops Google when `signal` aborts.
export async function* streamAnswer(q: Question, signal: AbortSignal): AsyncGenerator<Piece> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY missing");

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
    throw new Error(`google ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let answered = false;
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
        if (msg.error) throw new Error(`google ${msg.error.code}`);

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
        if (text) {
          answered = true;
          yield { text };
        }
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (!answered) throw new Error(`no text: ${reason}`);
  yield { finish: reason };
}
