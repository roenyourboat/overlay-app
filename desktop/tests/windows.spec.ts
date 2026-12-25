import { expect, type Page, test } from "@playwright/test";

// The app's Rust side doesn't run here, so this answers in its place. Nothing leaves the
// computer, and the real clipboard is left alone. With `byHand`, the test sends the answer
// itself with say(), then ends it with finish() or fail().
function fakeRust(byHand: boolean) {
  const callbacks: ((message: unknown) => void)[] = [];
  const seen = { copied: "", hides: 0, heights: [] as number[], pointerOver: false, region: null as unknown, updates: [] as string[] };
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (text: string) => void (seen.copied = text) },
  });
  Object.assign(window, {
    seen,
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
    __TAURI_INTERNALS__: {
      transformCallback: (callback: (message: unknown) => void) => callbacks.push(callback) - 1,
      unregisterCallback() {},
      async invoke(command: string, args: { event: string; handler: number; height: number; region: unknown; onText: { id: number } }) {
        if (command === "status") return { state: "needsKey", message: null };
        if (command === "hide_panel") seen.hides++;
        if (command === "fit_panel") seen.heights.push(args.height);
        if (command === "pointer_over_panel") return seen.pointerOver;
        if (command === "plugin:event|listen") {
          // Lets a test do what the tray item does.
          Object.assign(window, { [args.event]: (payload: unknown) => callbacks[args.handler]({ event: args.event, payload }) });
        }
        if (command === "check_update" || command === "install_update") {
          seen.updates.push(command);
          return new Promise((finish, fail) => Object.assign(window, { finish, fail }));
        }
        if (command === "ask_image") {
          seen.region = args.region;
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

// Asks, and sends a whole answer.
async function answerWith(page: Page, text: string) {
  await page.evaluate("ask()");
  await say(page, text);
  await page.evaluate("finish()");
  await expect(page.locator(".lead")).toHaveText(text);
  await expect(page.locator("#overlay-panel")).toHaveAttribute("data-down", "true");
}

test("the panel drops even when the reply comes at once", async ({ page }) => {
  await askByHand(page);
  await answerWith(page, "one");
  await page.evaluate("ask(); fail('No permission.')");
  await expect(page.getByRole("alert")).toHaveText("No permission.");
  await expect(page.locator("#overlay-panel")).toHaveAttribute("data-down", "true");
});

const earlier = (page: Page) => page.getByRole("button", { name: "Earlier answer" });
const later = (page: Page) => page.getByRole("button", { name: "Later answer" });

test("the first answer has nothing to look back at", async ({ page }) => {
  await askByHand(page);
  await answerWith(page, "one");
  await expect(earlier(page)).toHaveCount(0);
});

test("the last five answers can be looked back through", async ({ page }) => {
  await askByHand(page);
  for (const text of ["one", "two", "three", "four", "five", "six"]) await answerWith(page, text);
  await expect(later(page)).toBeDisabled();
  for (const text of ["five", "four", "three", "two"]) {
    await earlier(page).click();
    await expect(page.locator(".lead")).toHaveText(text);
  }
  await expect(page.getByText("1 of 5")).toBeVisible();
  await expect(earlier(page)).toBeDisabled();

  await later(page).click();
  await expect(page.locator(".lead")).toHaveText("three");
});

test("copying takes the answer that is showing", async ({ page }) => {
  await askByHand(page);
  await answerWith(page, "one");
  await answerWith(page, "two");
  await earlier(page).click();
  await page.getByRole("button", { name: "Copy" }).click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate("seen.copied")).toBe("one");

  await later(page).click();
  await expect(page.getByRole("button", { name: "Copy" })).toBeVisible();
});

test("a new question shows its own answer, not the one looked back at", async ({ page }) => {
  await askByHand(page);
  await answerWith(page, "one");
  await answerWith(page, "two");
  await earlier(page).click();
  await answerWith(page, "three");
  await expect(page.getByText("3 of 3")).toBeVisible();
});

test("an answer that failed is not kept, and earlier ones can still be read", async ({ page }) => {
  await askByHand(page);
  await answerWith(page, "one");
  await page.evaluate("ask()");
  await say(page, "half");
  await page.evaluate("fail('The answer was cut short.')");
  await expect(page.getByRole("alert")).toBeVisible();
  await earlier(page).click();
  await expect(page.locator(".answer > *")).toHaveText(["one"]);

  await answerWith(page, "three");
  await earlier(page).click();
  await expect(page.locator(".lead")).toHaveText("one");
  await expect(earlier(page)).toBeDisabled();
});

const openSettings = (page: Page) => page.getByRole("button", { name: "Text size and opacity" }).click();
const textSize = (page: Page) => page.locator(".lead").evaluate((lead) => parseFloat(getComputedStyle(lead).fontSize));
const colours = (page: Page) =>
  page.evaluate(() => [".cloth", ".lead"].map((name, i) => getComputedStyle(document.querySelector(name)!)[i ? "color" : "backgroundColor"]));

// Starts the panel again, as when the app is opened again on the same computer.
async function restart(page: Page) {
  await page.reload();
  await page.waitForFunction("window.ask");
}

test("larger text is kept for next time, and the window grows to fit it", async ({ page }) => {
  await askByHand(page);
  await answerWith(page, "42");
  await openSettings(page);
  await expect.poll(() => page.evaluate("seen.heights.length")).toBe(2);
  const before = await textSize(page);
  await page.getByRole("button", { name: "Larger text" }).click();
  const after = await textSize(page);
  expect(after).toBeGreaterThan(before);
  await expect.poll(() => page.evaluate("seen.heights.at(-1) > seen.heights.at(-2)")).toBe(true);

  await restart(page);
  await answerWith(page, "42");
  expect(await textSize(page)).toBe(after);
});

test("the text size stops at its smallest and largest", async ({ page }) => {
  await askByHand(page);
  await answerWith(page, "42");
  await openSettings(page);
  for (const name of ["Smaller text", "Larger text"]) {
    const button = page.getByRole("button", { name });
    for (let i = 0; i < 10 && (await button.isEnabled()); i++) await button.click();
    await expect(button).toBeDisabled();
  }
});

test("opacity changes what is behind the text, not the text, and is kept for next time", async ({ page }) => {
  await askByHand(page);
  await answerWith(page, "42");
  expect(await colours(page)).toEqual(["rgba(0, 0, 0, 0.92)", "rgb(255, 255, 255)"]);
  await openSettings(page);
  await page.getByRole("slider", { name: "Opacity" }).fill("70");
  expect(await colours(page)).toEqual(["rgba(0, 0, 0, 0.7)", "rgb(255, 255, 255)"]);

  await restart(page);
  await answerWith(page, "42");
  expect(await colours(page)).toEqual(["rgba(0, 0, 0, 0.7)", "rgb(255, 255, 255)"]);
});

for (const saved of ["not json", "null", '{"size":900,"opacity":0}', '{"size":"big"}']) {
  test(`saved settings that make no sense are left out: ${saved}`, async ({ page }) => {
    await page.addInitScript((saved) => localStorage.setItem("panel-look", saved), saved);
    await askByHand(page);
    await answerWith(page, "42");
    expect(await textSize(page)).toBe(28);
    expect(await colours(page)).toEqual(["rgba(0, 0, 0, 0.92)", "rgb(255, 255, 255)"]);
  });
}

const HALF = { x: 0, y: 0, width: 0.5, height: 1 };

// Asks with this in localStorage, on the monitor called "Desk".
async function askWithSaved(page: Page, saved: string) {
  await page.addInitScript((saved) => localStorage.setItem("regions", saved), saved);
  await askByHand(page);
  await page.evaluate("ask('Desk')");
}

test("a question is about the region saved for its monitor, and the panel says so", async ({ page }) => {
  await askWithSaved(page, JSON.stringify({ Desk: HALF, Laptop: { ...HALF, x: 0.5 } }));
  await expect(page.getByText("Reading your chosen area")).toBeVisible();
  expect(await page.evaluate("seen.region")).toEqual(HALF);
});

for (const [name, saved] of [
  ["another monitor's region", JSON.stringify({ Laptop: HALF })],
  ["what can't be read", "not json"],
  ["nothing at all", "null"],
  ["a region without a size", JSON.stringify({ Desk: { x: 0, y: 0 } })],
  ["a region with words in it", JSON.stringify({ Desk: { ...HALF, x: "left" } })],
]) {
  test(`with ${name} saved, a question is about the whole screen`, async ({ page }) => {
    await askWithSaved(page, saved);
    await expect(page.getByText("Reading your screen")).toBeVisible();
    expect(await page.evaluate("seen.region")).toBeNull();
  });
}

// Opens the window that covers the screen. It starts a tenth of the way down the monitor called
// "Desk", because the menu bar is above it.
async function choose(page: Page, saved?: object) {
  await page.setViewportSize({ width: 1000, height: 900 });
  await open(page, "/#/region");
  if (saved) await page.evaluate((saved) => localStorage.setItem("regions", JSON.stringify(saved)), saved);
  await page.waitForFunction("window.choose");
  await page.evaluate("choose({ monitor: 'Desk', place: { x: 0, y: 0.1, width: 1, height: 0.9 } })");
}

async function drag(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 4 });
  await page.mouse.up();
}

const saved = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("regions") ?? "null"));

test("dragging a box saves it for that monitor only, and closes the window", async ({ page }) => {
  await choose(page, { Laptop: HALF });
  await drag(page, [200, 100], [700, 500]);
  await expect.poll(() => hides(page)).toBe(1);
  const { Desk, Laptop } = await saved(page);
  expect(Laptop).toEqual(HALF);
  for (const [side, at] of Object.entries({ x: 0.2, y: 0.2, width: 0.5, height: 0.4 })) expect(Desk[side]).toBeCloseTo(at);
});

test("a box can be dragged from any corner, and stops at the edge of the screen", async ({ page }) => {
  await choose(page);
  await drag(page, [500, 450], [-50, -50]);
  await expect.poll(() => hides(page)).toBe(1);
  const { Desk } = await saved(page);
  for (const [side, at] of Object.entries({ x: 0, y: 0.1, width: 0.5, height: 0.45 })) expect(Desk[side]).toBeCloseTo(at);
});

test("a click is not a box", async ({ page }) => {
  await choose(page, { Desk: HALF });
  await drag(page, [300, 300], [304, 303]);
  await drag(page, [300, 300], [800, 303]);
  expect(await saved(page)).toEqual({ Desk: HALF });
  expect(await hides(page)).toBe(0);
});

test("Escape closes the window, even halfway through a box, and keeps what was saved", async ({ page }) => {
  await choose(page, { Desk: HALF });
  await page.mouse.move(200, 100);
  await page.mouse.down();
  await page.mouse.move(700, 500);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect.poll(() => hides(page)).toBe(1);
  expect(await saved(page)).toEqual({ Desk: HALF });
});

test("going back to the whole screen forgets that monitor's box only", async ({ page }) => {
  await choose(page, { Desk: HALF, Laptop: HALF });
  await page.getByRole("button", { name: "Use the whole screen" }).click();
  await expect.poll(() => hides(page)).toBe(1);
  expect(await saved(page)).toEqual({ Laptop: HALF });
});

test("the saved box shows where it is, until the window opens again without one", async ({ page }) => {
  await choose(page, { Desk: { x: 0.2, y: 0.2, width: 0.5, height: 0.4 } });
  await expect.poll(() => page.locator(".box").boundingBox()).toEqual({ x: 200, y: 100, width: 500, height: 400 });
  await page.getByRole("button", { name: "Use the whole screen" }).click();
  await page.evaluate("choose({ monitor: 'Desk', place: { x: 0, y: 0.1, width: 1, height: 0.9 } })");
  await expect(page.locator(".box")).toHaveCount(0);
});

// Does what "Check for updates..." in the tray's menu does. The test then answers with
// finish() or fail().
async function checkForUpdates(page: Page) {
  await page.waitForFunction("window['check-updates']");
  await page.evaluate("window['check-updates']()");
}
const updates = (page: Page) => page.evaluate("seen.updates");
const newer = "finish({ current: '0.1.0', newer: '0.2.0' })";

test("nothing is said about updates, or asked, until the menu item is clicked", async ({ page }) => {
  await open(page, "/");
  await page.waitForFunction("window['check-updates']");
  await expect(page.getByRole("status")).toBeEmpty();
  expect(await updates(page)).toEqual([]);
});

test("the newest version is said to be up to date", async ({ page }) => {
  await open(page, "/");
  await checkForUpdates(page);
  await expect(page.getByRole("status")).toHaveText("Checking for updates…");
  await page.evaluate("finish({ current: '0.1.0', newer: null })");
  await expect(page.getByRole("status")).toHaveText("Overlay 0.1.0 is up to date.");
  await expect(page.getByRole("button", { name: "Update and restart" })).toHaveCount(0);
});

test("a newer version is installed only when asked", async ({ page }) => {
  await open(page, "/");
  await checkForUpdates(page);
  await page.evaluate(newer);
  await expect(page.getByRole("status")).toContainText("Overlay 0.2.0 is ready. You have 0.1.0.");
  expect(await updates(page)).toEqual(["check_update"]);
  await page.getByRole("button", { name: "Update and restart" }).click();
  await expect(page.getByRole("status")).toHaveText("Updating… Overlay will restart by itself.");
  expect(await updates(page)).toEqual(["check_update", "install_update"]);
});

test("a check or an update that fails says why, and can be tried again", async ({ page }) => {
  await open(page, "/");
  await checkForUpdates(page);
  await page.evaluate("fail('No connection.')");
  await expect(page.getByRole("status")).toContainText("No connection.");
  await page.getByRole("button", { name: "Check again" }).click();
  await page.evaluate(newer);
  await page.getByRole("button", { name: "Update and restart" }).click();
  await page.evaluate("fail('No space.')");
  await expect(page.getByRole("status")).toContainText("No space.");
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByRole("status")).toHaveText("Checking for updates…");
  expect(await updates(page)).toEqual(["check_update", "check_update", "install_update", "check_update"]);
});

test("the menu item does nothing while an update is on its way", async ({ page }) => {
  await open(page, "/");
  await checkForUpdates(page);
  await checkForUpdates(page);
  expect(await updates(page)).toEqual(["check_update"]);
  await page.evaluate(newer);
  await page.getByRole("button", { name: "Update and restart" }).click();
  await checkForUpdates(page);
  await expect(page.getByRole("status")).toHaveText("Updating… Overlay will restart by itself.");
  expect(await updates(page)).toEqual(["check_update", "install_update"]);
});
