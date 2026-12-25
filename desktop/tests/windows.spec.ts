import { expect, type Page, test } from "@playwright/test";

// The app's Rust side doesn't run here, so this answers in its place. Nothing leaves the computer.
function fakeRust() {
  Object.assign(window, {
    __TAURI_INTERNALS__: {
      async invoke(command: string) {
        if (command === "status") return { state: "needsKey", message: null };
      },
    },
  });
}

let crashes: Error[];

async function open(page: Page, address: string) {
  crashes = [];
  page.on("pageerror", (crash) => crashes.push(crash));
  await page.addInitScript(fakeRust);
  await page.goto(address);
}

test.afterEach(() => expect(crashes).toEqual([]));

test("the main window draws", async ({ page }) => {
  await open(page, "/");
  await expect(page.getByRole("heading", { name: "Activate this computer" })).toBeVisible();
});
