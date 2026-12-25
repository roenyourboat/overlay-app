export type Call = { method: string; url: string; body: string; signal?: AbortSignal | null };
type Reply = { status?: number; json?: unknown; body?: BodyInit };

// The Stripe client keeps whichever fetch existed when it was created, so one wrapper
// is installed for the whole run and the current test's fake is swapped in behind it.
const real = globalThis.fetch;
let current = real;
globalThis.fetch = ((input, init) => current(input, init)) as typeof fetch;

// Stands in for Stripe and Supabase: records every request and returns canned replies.
export function fakeFetch(reply: (call: Call) => Reply | undefined) {
  const calls: Call[] = [];
  current = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = {
      method: init?.method ?? "GET",
      url: decodeURIComponent(String(input instanceof Request ? input.url : input)),
      body: String(init?.body ?? ""),
      signal: init?.signal,
    };
    calls.push(call);
    const { status = 200, json, body } = reply(call) ?? {};
    return new Response(body ?? (json === undefined ? null : JSON.stringify(json)), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { calls, restore: () => void (current = real) };
}
