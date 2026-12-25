import { expect, type Page, test } from "@playwright/test";

// The app's Rust side doesn't run here, so this answers in its place. Nothing leaves the
// computer. With `byHand`, the test sends the answer itself with say(), then ends it with
// finish() or fail().
function fakeRust(byHand: boolean) {
  const callbacks: ((message: unknown) => void)[] = [];
  const seen = { hides: 0 };
  Object.assign(window, {
    seen,
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
    __TAURI_INTERNALS__: {
      transformCallback: (callback: (message: unknown) => void) => callbacks.push(callback) - 1,
      unregisterCallback() {},
      async invoke(command: string, args: { event: string; handler: number; onText: { id: number } }) {
        if (command === "status") return { state: "needsKey", message: null };
        if (command === "hide_panel") seen.hides++;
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

const hides = (page: Page) => page.evaluate("seen.hides");

test.afterEach(() => expect(crashes).toEqual([]));

test("the main window draws", async ({ page }) => {
  await open(page, "/");
  await expect(page.getByRole("heading", { name: "Activate this computer" })).toBeVisible();
});

test("the answer panel draws", async ({ page }) => {
  await open(page, "/#/overlay");
  await expect(page.getByText("Reading your screen")).toBeVisible();
});

test("the panel shows the answer, and is rolled up with the button or Escape", async ({ page }) => {
  await open(page, "/#/overlay");
  await ask(page);
  await expect(page.locator(".answer")).toContainText("print(391)");
  await page.getByRole("button", { name: "Roll up" }).click();
  await expect.poll(() => hides(page)).toBe(1);
  await ask(page);
  await page.keyboard.press("Escape");
  await expect.poll(() => hides(page)).toBe(2);
});
