import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { type Call, fakeFetch } from "./fake-fetch";
import { POST } from "@/app/api/answer/route";

test.beforeEach(() => {
  process.env.GEMINI_API_KEY = "fake";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "fake";
});

const TOKEN = `dv1_${"a".repeat(64)}`;
const ask = (body: unknown = { text: "hi" }, token: string | null = TOKEN, signal?: AbortSignal) =>
  POST(
    new Request("http://test/api/answer", {
      method: "POST",
      signal,
      body: JSON.stringify(body),
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
    })
  );

// One message of Google's stream. Real ones end in CRLF, which some parsers miss.
// Only the last one carries a finish reason.
const chunk = (text: string, newline = "\r\n", finishReason?: string) =>
  "data: " +
  JSON.stringify({
    candidates: [{ content: { parts: [{ text }] }, finishReason }],
    usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200, thoughtsTokenCount: 300 },
  }) +
  newline +
  newline;

const active = { id: "lic_1", status: "active", seats: 2, current_period_end: null, devices: [{ revoked_at: null }] };
const SOON = "2099-01-01T00:00:00Z";
type World = { licence?: object; device?: object; expires_at?: string; used?: number; google?: () => { status?: number; body?: BodyInit } };
const world = ({ licence = active, device = {}, expires_at = SOON, used = 1, google = () => ({ body: chunk("Hello ") + chunk("world", "\r\n", "STOP") }) }: World = {}) =>
  (c: Call) => {
    if (c.url.includes("googleapis.com")) return google();
    if (c.url.includes("/device_tokens"))
      return { json: [{ expires_at, devices: { id: "dev_1", revoked_at: null, licenses: licence, ...device } }] };
    if (c.url.includes("/rpc/consume_quota")) return { json: used };
    return { status: 201 };
  };

const saved = (calls: Call[]) =>
  calls.filter((c) => c.method === "POST" && c.url.endsWith("/rest/v1/answers")).map((c) => JSON.parse(c.body));
const askedGoogle = (calls: Call[]) => calls.some((c) => c.url.includes("googleapis.com"));
const frames = (body: string) =>
  body.split("\n\n").filter(Boolean).map((f) => JSON.parse(f.replace("data: ", "")));

for (const [name, token] of [["no token", null], ["a licence key alone", "0123456789abcdef01234567"], ["a refresh token", `rf1_${"a".repeat(64)}`]] as const) {
  test(`${name} is refused without touching the database`, async () => {
    const net = fakeFetch(world());
    const res = await ask(undefined, token).finally(net.restore);
    expect(res.status).toBe(401);
    expect(net.calls).toHaveLength(0);
  });
}

for (const [name, status, w] of [
  ["an expired token", 401, { expires_at: "2026-01-01T00:00:00Z" }],
  ["a blocked computer", 403, { device: { revoked_at: "2026-01-01T00:00:00Z" } }],
  ["a canceled licence", 403, { licence: { ...active, status: "canceled" } }],
  ["a licence whose paid period ended a week ago", 403, { licence: { ...active, current_period_end: new Date(Date.now() - 7 * 864e5).toISOString() } }],
] as const) {
  test(`${name} is refused before the question reaches Google`, async () => {
    const net = fakeFetch(world(w));
    const res = await ask().finally(net.restore);
    expect(res.status).toBe(status);
    expect(askedGoogle(net.calls)).toBe(false);
  });
}

test("a database outage is not blamed on the customer", async () => {
  const net = fakeFetch(() => ({ status: 400, json: { code: "XX000", message: "db exploded" } }));
  const res = await ask().finally(net.restore);
  expect(res.status).toBe(503);
  expect(await res.text()).not.toContain("exploded");
});

test("an empty question is refused and not counted", async () => {
  const net = fakeFetch(world());
  const res = await ask({}).finally(net.restore);
  expect(res.status).toBe(400);
  expect(net.calls.some((c) => c.url.includes("/rpc/"))).toBe(false);
});

test("the daily limit stops the request before it costs anything", async () => {
  const net = fakeFetch(world({ used: -1 }));
  const res = await ask().finally(net.restore);
  expect(res.status).toBe(402);
  expect(askedGoogle(net.calls)).toBe(false);
});

test("a computer that asks too fast is refused, and it isn't counted or sent to Google", async () => {
  const holder = globalThis as Record<symbol, unknown>;
  const cloudflare = Symbol.for("__cloudflare-context__");
  const seen: string[] = [];
  // Stands in for Cloudflare, allowing each computer one question.
  const limit = async ({ key }: { key: string }) => ({ success: !seen.includes(key) && !!seen.push(key) });
  holder[cloudflare] = { env: { ANSWER_LIMITER: { limit } }, ctx: {}, cf: {} };
  try {
    const first = fakeFetch(world());
    await (await ask()).text().finally(first.restore);

    const second = fakeFetch(world());
    const refused = await ask().finally(second.restore);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    expect(await refused.json()).toEqual({ error: "That's a lot of questions at once. Please wait a minute." });
    expect(askedGoogle(second.calls)).toBe(false);
    expect(second.calls.some((c) => c.url.includes("/rpc/"))).toBe(false);

    const other = fakeFetch(world({ device: { id: "dev_2" } }));
    const answered = await ask();
    await answered.text().finally(other.restore);
    expect(answered.status).toBe(200);
  } finally {
    delete holder[cloudflare];
  }
});

// Without this entry, nothing would be limited and nothing would say so.
test("Cloudflare is told the limit on questions", () => {
  expect(readFileSync("wrangler.jsonc", "utf8")).toMatch(/"ANSWER_LIMITER".*"limit": 10, "period": 60/);
});

for (const [name, newline] of [["CRLF", "\r\n"], ["LF", "\n"]]) {
  test(`streams the answer and saves its cost when Google sends ${name}`, async () => {
    const google = () => ({ body: chunk("Hello ", newline) + chunk("wörld", newline, "STOP") });
    const net = fakeFetch(world({ google, used: 480 }));
    const res = await ask();
    const body = frames(await res.text().finally(net.restore));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-quota-warning")).toBe("low");
    expect(body.map((f) => f.t ?? "").join("")).toBe("Hello wörld");
    expect(body.at(-1)).toMatchObject({ done: true, cut: false, remaining: 20 });

    // 1000 in at $0.30 per million, 200 + 300 thinking out at $2.50 per million.
    const cost = 0.00155;
    expect(saved(net.calls)).toEqual([
      expect.objectContaining({ license_id: "lic_1", device_id: "dev_1", status: "ok", input_tokens: 1000, output_tokens: 500, cost_usd: cost }),
    ]);
    const usage = net.calls.find((c) => c.url.includes("/rpc/add_usage"))!;
    expect(JSON.parse(usage.body)).toEqual({ p_license: "lic_1", p_in: 1000, p_out: 500, p_cost: cost });
  });
}

for (const [name, finish, error] of [
  ["reaches the length limit", "MAX_TOKENS", "MAX_TOKENS"],
  ["ends without a finish reason", undefined, "unknown"],
]) {
  test(`an answer that ${name} is marked as cut off`, async () => {
    const net = fakeFetch(world({ google: () => ({ body: chunk("def insert(", "\r\n", finish) }) }));
    const body = frames(await (await ask()).text().finally(net.restore));
    expect(body[0]).toEqual({ t: "def insert(" });
    expect(body.at(-1)).toMatchObject({ done: true, cut: true });
    expect(saved(net.calls)[0]).toMatchObject({ status: "cut", error, output_tokens: 500 });
  });
}

test("a screenshot is passed to Google with its type", async () => {
  const net = fakeFetch(world());
  await (await ask({ mode: "math", image: "QUJD", mimeType: "image/png" })).text().finally(net.restore);
  const sent = JSON.parse(net.calls.find((c) => c.url.includes("googleapis.com"))!.body);
  expect(sent.contents[0].parts).toEqual([{ inlineData: { mimeType: "image/png", data: "QUJD" } }]);
  expect(saved(net.calls)[0]).toMatchObject({ mode: "math", image_bytes: 3 });
});

test("a question to solve is worked out before it is answered, with room for the working", async () => {
  const net = fakeFetch(world());
  const res = await ask({ mode: "solve", image: "QUJD" });
  await res.text().finally(net.restore);
  expect(res.status).toBe(200);
  const sent = JSON.parse(net.calls.find((c) => c.url.includes("googleapis.com"))!.body);
  expect(sent.systemInstruction.parts[0].text).toContain("Work it out first, then give the final answer");
  expect(sent.generationConfig.maxOutputTokens).toBe(2048);
  expect(saved(net.calls)[0]).toMatchObject({ mode: "solve" });
});

test("a Google error is saved but its details are not shown", async () => {
  const net = fakeFetch(world({ google: () => ({ status: 500, body: "secret project 12345" }) }));
  const body = await (await ask()).text().finally(net.restore);
  expect(frames(body).some((f) => f.e)).toBe(true);
  expect(body).not.toContain("12345");
  expect(saved(net.calls)[0]).toMatchObject({ status: "error", error: "google 500" });
});

test("a reply with no text is an error, not a blank answer", async () => {
  const blocked = 'data: {"promptFeedback":{"blockReason":"SAFETY"}}\r\n\r\n';
  const net = fakeFetch(world({ google: () => ({ body: blocked }) }));
  const body = frames(await (await ask()).text().finally(net.restore));
  expect(body.some((f) => f.e)).toBe(true);
  expect(saved(net.calls)[0]).toMatchObject({ status: "error", error: "no answer: SAFETY" });
});

const askedTimes = (calls: Call[]) => calls.filter((c) => c.url.includes("googleapis.com")).length;
const googleError = (code: number) => `data: ${JSON.stringify({ error: { code } })}\r\n\r\n`;
type Google = NonNullable<World["google"]>;
const works: Google = () => ({ body: chunk("Hello ") + chunk("world", "\r\n", "STOP") });
// Google's replies in order; the last one repeats.
const inTurn = (...replies: Google[]): Google => () => (replies.length > 1 ? replies.shift()! : replies[0])();

for (const [name, fails] of [
  ["is overloaded", () => ({ status: 503, body: "overloaded" })],
  ["fails inside the stream", () => ({ body: googleError(500) })],
  ["sends nothing", () => ({ body: chunk("", "\r\n", "STOP") })],
  ["drops the connection", () => { throw new TypeError("fetch failed"); }],
  ["fails as its working starts", () => ({ body: chunk("<wo") + googleError(503) })],
  ["fails partway through its working", () => ({ body: chunk("<work>3 x ") + chunk("24") + googleError(503) })],
  ["stops partway through its working", () => ({ body: chunk("<work>3 x ") })],
  ["sends its working but no answer", () => ({ body: chunk("<work>3 x 24</work>\n", "\r\n", "STOP") })],
] as [string, Google][]) {
  test(`when Google ${name}, it is asked once more and the customer only sees the answer`, async () => {
    const net = fakeFetch(world({ google: inTurn(fails, works) }));
    const body = frames(await (await ask()).text().finally(net.restore));
    expect(body.map((f) => f.t ?? "").join("")).toBe("Hello world");
    expect(body.some((f) => f.e)).toBe(false);
    expect(askedTimes(net.calls)).toBe(2);
    expect(net.calls.filter((c) => c.url.includes("/rpc/consume_quota"))).toHaveLength(1);
    expect(saved(net.calls)).toEqual([expect.objectContaining({ status: "ok", error: null })]);
  });
}

test("Google is not asked a third time", async () => {
  const net = fakeFetch(world({ google: () => ({ status: 503, body: "overloaded" }) }));
  const body = frames(await (await ask()).text().finally(net.restore));
  expect(body.filter((f) => f.e)).toHaveLength(1);
  expect(askedTimes(net.calls)).toBe(2);
  expect(saved(net.calls)).toEqual([expect.objectContaining({ status: "error", error: "google 503" })]);
});

for (const [name, fails] of [
  ["its limit is used up", () => ({ status: 429, body: "quota" })],
  ["the question is refused", () => ({ status: 400, body: "bad request" })],
  ["the picture is blocked", () => ({ body: 'data: {"promptFeedback":{"blockReason":"SAFETY"}}\r\n\r\n' })],
  ["part of the answer was already shown", () => ({ body: chunk("Hel") + googleError(503) })],
  ["part of the answer was shown after its working", () => ({ body: chunk("<work>3 x 24</work>\n7") + googleError(503) })],
  ["its working reaches the length limit", () => ({ body: chunk("<work>3 x ", "\r\n", "MAX_TOKENS") })],
] as [string, Google][]) {
  test(`Google is not asked again when ${name}`, async () => {
    const net = fakeFetch(world({ google: inTurn(fails, works) }));
    const body = frames(await (await ask()).text().finally(net.restore));
    expect(body.filter((f) => f.e)).toHaveLength(1);
    expect(askedTimes(net.calls)).toBe(1);
  });
}

test("the working is passed on with the start of the answer, and the rest as it comes", async () => {
  const google = () => ({ body: chunk("<work>3 x ") + chunk("24</work>\n") + chunk("7") + chunk("2", "\r\n", "STOP") });
  const net = fakeFetch(world({ google }));
  const body = frames(await (await ask()).text().finally(net.restore));
  expect(body.filter((f) => f.t).map((f) => f.t)).toEqual(["<work>3 x 24</work>\n7", "2"]);
  expect(body.at(-1)).toMatchObject({ done: true, cut: false });
});

test("the cost of a failed try is counted too", async () => {
  const net = fakeFetch(world({ google: inTurn(() => ({ body: chunk("", "\r\n", "STOP") }), works) }));
  await (await ask()).text().finally(net.restore);
  expect(saved(net.calls)[0]).toMatchObject({ input_tokens: 2000, output_tokens: 1000 });
});

test("Google is not asked again once the app is closed", async () => {
  const net = fakeFetch(world({ google: inTurn(() => ({ status: 503, body: "overloaded" }), works) }));
  const app = new AbortController();
  await ask(undefined, undefined, app.signal);
  await expect.poll(() => askedTimes(net.calls)).toBe(1);
  app.abort();
  await expect.poll(() => saved(net.calls)).toEqual([expect.objectContaining({ status: "stopped" })]);
  net.restore();
  expect(askedTimes(net.calls)).toBe(1);
});

// Runs with every wait 20 times shorter, so a slow Google doesn't make for slow tests.
async function hurried<T>(run: () => Promise<T>): Promise<T> {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((f: () => void, ms = 0) => real(f, ms / 20)) as typeof setTimeout;
  return run().finally(() => void (globalThis.setTimeout = real));
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// A reply whose parts arrive the given number of milliseconds after Google is asked.
const timed = (...parts: [number, string][]): Google => () => ({
  body: new ReadableStream({
    async start(c) {
      let now = 0;
      for (const [at, text] of parts) {
        await wait(at - now);
        now = at;
        c.enqueue(new TextEncoder().encode(text));
      }
      c.close();
    },
  }),
});
const says = (text: string) => chunk(text, "\r\n", "STOP");
const stopped = (calls: Call[]) => calls.filter((c) => c.url.includes("googleapis.com")).map((c) => c.signal!.aborted);

for (const [name, replies, answer, dropped] of [
  ["the second reply is used when it is quicker", [timed([7000, says("first")]), timed([1000, says("second")])], "second", [true, false]],
  ["the first reply is still used when it is quicker", [timed([3000, says("first")]), timed([4000, says("second")])], "first", [false, true]],
  ["the first reply is still used when the second fails", [timed([4000, says("first")]), () => ({ status: 429, body: "quota" })], "first", [false, true]],
  ["the second reply is used when the first then fails", [timed([3000, googleError(503)]), timed([2000, says("second")])], "second", [true, false]],
] as [string, Google[], string, boolean[]][]) {
  test(`when Google says nothing for 2.5 seconds it is asked again, and ${name}`, async () => {
    const net = fakeFetch(world({ google: inTurn(...replies) }));
    const body = frames(await hurried(async () => (await ask()).text()).finally(net.restore));
    expect(body.map((f) => f.t ?? "").join("")).toBe(answer);
    expect(body.some((f) => f.e)).toBe(false);
    expect(stopped(net.calls)).toEqual(dropped);
    expect(net.calls.filter((c) => c.url.includes("/rpc/consume_quota"))).toHaveLength(1);
    expect(saved(net.calls)).toEqual([expect.objectContaining({ status: "ok", error: null })]);
  });
}

for (const [name, reply] of [
  ["answers within 2.5 seconds", timed([2000, says("Hello")])],
  ["is already working it out by then", timed([2000, chunk("<work>1")], [4000, says("</work>\nHello")])],
] as [string, Google][]) {
  test(`Google is only asked once when it ${name}`, async () => {
    const net = fakeFetch(world({ google: reply }));
    const body = frames(await hurried(async () => (await ask()).text()).finally(net.restore));
    expect(body.map((f) => f.t ?? "").join("")).toContain("Hello");
    expect(askedTimes(net.calls)).toBe(1);
  });
}

test("Google is never asked a third time, however slow it is", async () => {
  const net = fakeFetch(world({ google: timed([3000, googleError(503)]) }));
  const body = frames(await hurried(async () => (await ask()).text()).finally(net.restore));
  expect(body.filter((f) => f.e)).toHaveLength(1);
  expect(askedTimes(net.calls)).toBe(2);
  expect(saved(net.calls)).toEqual([expect.objectContaining({ status: "error", error: "google 503" })]);
});

test("when both requests fail, the last reason is the one saved", async () => {
  const google = inTurn(() => ({ status: 503, body: "overloaded" }), () => ({ status: 429, body: "quota" }));
  const net = fakeFetch(world({ google }));
  await hurried(async () => (await ask()).text()).finally(net.restore);
  expect(saved(net.calls)[0]).toMatchObject({ status: "error", error: "google 429" });
});

test("the cost of both requests is counted", async () => {
  const google = inTurn(timed([3000, chunk("<work>1")], [9000, says("</work>\nfirst")]), timed([1000, says("second")]));
  const net = fakeFetch(world({ google }));
  const body = frames(await hurried(async () => (await ask()).text()).finally(net.restore));
  expect(body[0]).toEqual({ t: "second" });
  expect(saved(net.calls)[0]).toMatchObject({ input_tokens: 2000, output_tokens: 1000 });
});

test("a slow Google is not asked again once the app is closed", async () => {
  const net = fakeFetch(world({ google: timed([4000, says("first")]) }));
  const app = new AbortController();
  await hurried(async () => {
    await ask(undefined, undefined, app.signal);
    await wait(1000);
    app.abort();
    await wait(6000);
  }).finally(net.restore);
  expect(askedTimes(net.calls)).toBe(1);
  expect(saved(net.calls)).toEqual([expect.objectContaining({ status: "stopped" })]);
});

// The stream is cancelled in Node; on Cloudflare only the request's signal reports it.
for (const how of ["stream", "signal"]) {
  test(`closing the app mid-answer stops Google and saves the cost so far (${how})`, async () => {
    let stopped = false;
    const endless = new ReadableStream({
      async pull(c) {
        await new Promise((r) => setTimeout(r, 5));
        c.enqueue(new TextEncoder().encode(chunk("x")));
      },
      cancel: () => void (stopped = true),
    });
    const net = fakeFetch(world({ google: () => ({ body: endless }) }));
    const app = new AbortController();
    const reader = (await ask(undefined, undefined, app.signal)).body!.getReader();
    await reader.read();
    if (how === "stream") await reader.cancel();
    else app.abort();
    await expect.poll(() => saved(net.calls)).toEqual([
      expect.objectContaining({ status: "stopped", input_tokens: 1000, output_tokens: 500 }),
    ]);
    net.restore();
    expect(stopped).toBe(true);
  });
}
