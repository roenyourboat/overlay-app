import { expect, type Page, test } from "@playwright/test";

// The app's Rust side doesn't run here, so this answers in its place. Nothing leaves the
// computer, and the real clipboard is left alone. With `byHand`, the test sends the answer
// itself with say(), then ends it with finish() or fail().
function fakeRust(byHand: boolean) {
  const callbacks: ((message: unknown) => void)[] = [];
  const seen = { copied: "", hides: 0, heights: [] as number[], pointerOver: false };
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (text: string) => void (seen.copied = text) },
  });
  Object.assign(window, {
    seen,
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
    __TAURI_INTERNALS__: {
      transformCallback: (callback: (message: unknown) => void) => callbacks.push(callback) - 1,
      unregisterCallback() {},
      async invoke(command: string, args: { event: string; handler: number; height: number; onText: { id: number } }) {
        if (command === "status") return { state: "needsKey", message: null };
        if (command === "hide_panel") seen.hides++;
        if (command === "fit_panel") seen.heights.push(args.height);
        if (command === "pointer_over_panel") return seen.pointerOver;
        if (command === "plugin:event|listen") {
          // Lets a test do what the tray item does.
          Object.assign(window, { [args.event]: () => callbacks[args.handler]({ event: args.event }) });
        }
        if (command === "ask_image") {
          let index = 0;
          const say = (message: string) => callbacks[args.onText.id]({ index: index++, message });
          if (byHand) return new Promise((finish, fail) => Object.assign(window, { say, finish, fail }));
          // A real answer takes a moment, and the panel shows that it is waiting.
          await new Promise((done) => setTimeout(done, 100));
          ["Like this:\n```python\nprint(", "391)\n```\nDone."].forEach(say);
        }
      },
    },
  });
}

let crashes: Error[];

async function open(page: Page, address: string, byHand = false) {
  crashes = [];
  page.on("pageerror", (crash) => crashes.push(crash));
  await page.addInitScript(fakeRust, byHand);
  await page.goto(address);
}

async function ask(page: Page) {
  await page.waitForFunction("window.ask");
  await page.evaluate("ask()");
  await expect(page.locator("#overlay-panel")).toHaveAttribute("data-down", "true");
}

// Asks, and leaves the test to send the answer.
async function askByHand(page: Page) {
  await page.clock.install();
  await open(page, "/#/overlay", true);
  await page.waitForFunction("window.ask");
  await page.evaluate("ask()");
  await page.waitForFunction("window.say");
}

const say = (page: Page, text: string) => page.evaluate(`say(${JSON.stringify(text)})`);
const hides = (page: Page) => page.evaluate("seen.hides");
// As when an app in full screen is in front of the panel.
const cover = (page: Page, covered: boolean) =>
  page.evaluate(`Object.defineProperty(document, "hidden", { value: ${covered}, configurable: true })`);

test.afterEach(() => expect(crashes).toEqual([]));

test("the main window draws", async ({ page }) => {
  await open(page, "/");
  await expect(page.getByRole("heading", { name: "Activate this computer" })).toBeVisible();
});

test("the answer panel draws", async ({ page }) => {
  await open(page, "/#/overlay");
  await expect(page.getByText("Reading your screen")).toBeVisible();
});

test("the panel shows an answer, with its code in a box", async ({ page }) => {
  await open(page, "/#/overlay");
  await ask(page);
  await expect(page.locator(".answer > *")).toHaveText(["Like this:", "print(391)", "Done."]);
  await expect(page.locator("pre")).toHaveText("print(391)");
});

test("the answer can be copied, and rolled up with the button or Escape", async ({ page }) => {
  await open(page, "/#/overlay");
  await ask(page);
  await page.getByRole("button", { name: "Copy" }).click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate("seen.copied")).toBe("Like this:\n```python\nprint(391)\n```\nDone.");

  await page.getByRole("button", { name: "Roll up" }).click();
  await expect.poll(() => page.evaluate("seen.hides")).toBe(1);
  await ask(page);
  await page.keyboard.press("Escape");
  await expect.poll(() => page.evaluate("seen.hides")).toBe(2);
});

test("the answer shows as it arrives, and can be copied once it is whole", async ({ page }) => {
  await askByHand(page);
  await say(page, "42\n\nSix times");
  await expect(page.locator("#overlay-panel")).toHaveAttribute("data-down", "true");
  await expect(page.locator(".answer > *")).toHaveText(["42", "Six times"]);
  await say(page, " seven.");
  await expect(page.locator(".answer > *")).toHaveText(["42", "Six times seven."]);
  await expect(page.getByRole("button", { name: "Copy" })).toHaveCount(0);

  await page.evaluate("finish()");
  await expect(page.getByRole("button", { name: "Copy" })).toBeVisible();
});

test("the window is resized only when the answer gets taller", async ({ page }) => {
  await askByHand(page);
  await say(page, "4");
  await say(page, "2");
  await expect(page.locator(".answer")).toHaveText("42");
  expect(await page.evaluate("seen.heights.length")).toBe(1);

  await say(page, "\n\nSix times seven.");
  await expect.poll(() => page.evaluate("seen.heights.length")).toBe(2);
  expect(await page.evaluate("seen.heights[1] > seen.heights[0]")).toBe(true);
});

test("maths waits until it is whole", async ({ page }) => {
  await askByHand(page);
  await say(page, "\\(x");
  await expect(page.getByText("Reading your screen")).toBeVisible();
  await say(page, " = 2\\)\n\nHalve \\(2x");
  await expect(page.locator(".answer > *")).toHaveCount(2);
  await expect(page.locator(".lead math")).toBeVisible();
  await expect(page.locator(".answer > *").last()).toHaveText("Halve");
});

test("code with a bracket like maths is not held back", async ({ page }) => {
  await askByHand(page);
  await say(page, "Like this:\n```python\nre.sub(r\"\\(\", x)\nprint(x)");
  await expect(page.locator("pre")).toHaveText('re.sub(r"\\(", x)\nprint(x)');
});

for (const [name, text, shown] of [
  ["code", "Use `\\(` to match a bracket.\nThe backslash", ["Use \\( to match a bracket.", "The backslash"]],
  ["an earlier line", "Write \\( first.\nThen close", ["Write \\( first.", "Then close"]],
  ["a sentence", "Use $$ for the process id.\nThe shell", ["Use $$ for the process id.", "The shell"]],
  ["an earlier paragraph", "Type this:\n$$\n\nThe shell", ["Type this:", "$$", "The shell"]],
] as const) {
  test(`a maths mark in ${name} doesn't hold back what follows`, async ({ page }) => {
    await askByHand(page);
    await say(page, text);
    await expect(page.locator(".answer > *")).toContainText([...shown]);
  });
}

// What the panel would show after each letter of the answer.
async function stages(page: Page, answer: string) {
  await open(page, "/");
  return page.evaluate(async (answer) => {
    const file = "/src/Answer.tsx";
    const { toBlocks } = await import(file);
    return Array.from(answer, (_, i) => toBlocks(answer.slice(0, i + 1), true) as { kind: string; body: string }[]);
  }, answer);
}

for (const answer of [
  "\\(x = 4\\)\n\nHalve it.",
  "$$x = 4$$\n\nHalve it.",
  "---\n42",
  "***\n42",
  "# 42\n\nSix times seven.",
  "-5\n\nTake 8 from 3.",
  "```python\nprint(1)\n```\nDone.",
]) {
  test(`once it shows, the answer never goes blank: ${JSON.stringify(answer)}`, async ({ page }) => {
    const all = await stages(page, answer);
    const started = all.findIndex((blocks) => blocks.length > 0);
    expect(all.slice(started).filter((blocks) => !blocks.length || blocks.some((b) => !b.body))).toEqual([]);
  });
}

test("the marks around maths never show", async ({ page }) => {
  const all = await stages(page, "\\(x = 4\\)\n\\[2x\n= 8\\]\nSo \\(a\\) and \\(b\\), or $$y = 1$$\n$$\nz = 2\n$$\nDone.");
  const text = all.flat().filter((block) => block.kind === "text" && /\\[[(]|\$|\\$/.test(block.body.replace(/\\\(.*?\\\)/g, "")));
  expect(text).toEqual([]);
});

test("maths without its marks waits until it is whole", async ({ page }) => {
  const all = await stages(page, "16\\pi, 3x^2, \\frac{8 + 2}{5}, done");
  expect(all.flat().filter((block) => /(?:\\[a-z]*|\^|\{[^}]*|\\frac\{[^}]*\})$/.test(block.body))).toEqual([]);
});

test("the marks around code never show", async ({ page }) => {
  const all = await stages(page, "```js\nf()\n```\nDone.");
  expect(all.flat().filter((block) => block.body.includes("`"))).toEqual([]);
});

test("maths in the top line is drawn even without its marks", async ({ page }) => {
  await askByHand(page);
  await say(page, "(a) 16\\pi, (b) 3x^2 + 2, (c) 10^-23, (d) \\frac{8 + 2}{5}\n\nEach part on its own.");
  await page.evaluate("finish()");
  await expect(page.locator(".lead math")).toHaveCount(4);
  await expect(page.locator(".lead")).not.toContainText(/[\\^{}]/);
  await expect(page.locator(".lead msup").last()).toHaveText(/^10[-\u2212]23$/);
  await expect(page.locator(".lead msup").last().locator("> *").last()).toHaveText(/^[-\u2212]23$/);
});

for (const lead of ["C:\\Users\\sam", "\\d+ finds a number", "[^a-z] finds the rest", "max_value"]) {
  test(`a top line that only looks like maths is left alone: ${lead}`, async ({ page }) => {
    await askByHand(page);
    await say(page, lead);
    await page.evaluate("finish()");
    await expect(page.locator(".lead")).toHaveText(lead);
    await expect(page.locator(".lead math")).toHaveCount(0);
  });
}

test("a panel rolled up during the answer stays up", async ({ page }) => {
  await askByHand(page);
  await say(page, "42");
  await page.getByRole("button", { name: "Roll up" }).click();
  await expect.poll(() => hides(page)).toBe(1);

  await say(page, "\n\nSix times seven.");
  await page.evaluate("finish()");
  await expect(page.locator(".answer > *")).toHaveCount(2);
  await expect(page.locator("#overlay-panel")).toHaveAttribute("data-down", "false");
});

test("the panel hides 30 seconds after the answer ends", async ({ page }) => {
  await askByHand(page);
  await say(page, "42");
  await page.clock.runFor(60_000);
  expect(await hides(page)).toBe(0);

  await page.evaluate("finish()");
  await expect(page.getByRole("button", { name: "Copy" })).toBeVisible();
  await page.clock.runFor(25_000);
  expect(await hides(page)).toBe(0);
  await page.clock.runFor(6_000);
  await expect.poll(() => hides(page)).toBe(1);
});

test("the panel hides on time even when the system slows the page's timers", async ({ page }) => {
  await askByHand(page);
  await say(page, "42");
  await page.evaluate("finish()");
  await expect(page.getByRole("button", { name: "Copy" })).toBeVisible();
  await page.clock.fastForward(31_000); // runs each timer once, however many times it was due
  await expect.poll(() => hides(page)).toBe(1);
});

test("the panel waits while the pointer is over it, then for 30 seconds more", async ({ page }) => {
  await askByHand(page);
  await page.evaluate("seen.pointerOver = true");
  await say(page, "42");
  await page.evaluate("finish()");
  await expect(page.getByRole("button", { name: "Copy" })).toBeVisible();
  await page.clock.runFor(90_000);
  expect(await hides(page)).toBe(0);

  await page.evaluate("seen.pointerOver = false");
  await page.clock.runFor(25_000);
  expect(await hides(page)).toBe(0);
  await page.clock.runFor(6_000);
  await expect.poll(() => hides(page)).toBe(1);
});

test("the 30 seconds start once the answer can be seen", async ({ page }) => {
  await askByHand(page);
  await cover(page, true);
  await say(page, "42");
  await page.evaluate("finish()");
  await expect(page.getByRole("button", { name: "Copy" })).toBeVisible();
  // The pointer can be where the panel is without the panel being in view.
  await page.evaluate("seen.pointerOver = true");
  await page.clock.runFor(5_000);
  await page.evaluate("seen.pointerOver = false");
  await page.clock.runFor(60_000);
  expect(await hides(page)).toBe(0);

  await cover(page, false);
  await page.clock.runFor(29_000);
  expect(await hides(page)).toBe(0);
  await page.clock.runFor(3_000);
  await expect.poll(() => hides(page)).toBe(1);
});

test("an answer that has been seen still hides on time once it is covered", async ({ page }) => {
  await askByHand(page);
  await say(page, "42");
  await page.evaluate("finish()");
  await expect(page.getByRole("button", { name: "Copy" })).toBeVisible();
  await page.clock.runFor(10_000);
  await cover(page, true);
  await page.clock.runFor(22_000);
  await expect.poll(() => hides(page)).toBe(1);
});

test("a problem stays up, next to what arrived before it", async ({ page }) => {
  await askByHand(page);
  await say(page, "42");
  await page.evaluate("fail('The answer was cut short.')");
  await expect(page.getByRole("alert")).toHaveText("The answer was cut short.");
  await expect(page.locator(".lead")).toHaveText("42");
  await page.clock.runFor(90_000);
  expect(await hides(page)).toBe(0);
});
