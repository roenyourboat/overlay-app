import { defineConfig } from "@playwright/test";

const port = 4179;

// Chrome is already on GitHub's runners, so CI has no browser to download.
export default defineConfig({
  testDir: "tests",
  use: { channel: "chrome", baseURL: `http://localhost:${port}` },
  webServer: { command: `vite --port ${port}`, port },
});
