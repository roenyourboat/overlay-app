import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const { version, plugins } = JSON.parse(readFileSync(at("../src-tauri/tauri.conf.json"), "utf8"));
const tag = `v${version}`;
const downloads = ["Overlay_aarch64.app.tar.gz", "Overlay_x64.app.tar.gz", `Overlay_${version}_x64-setup.exe`];

// The key's own number, which is also in everything it signs.
const publicKey = Buffer.from(plugins.updater.pubkey, "base64").toString().split("\n")[1];
const number = Buffer.from(publicKey, "base64").subarray(2, 10);
const signature = (by) => {
  const signed = Buffer.concat([Buffer.from("ED"), by, Buffer.alloc(64)]).toString("base64");
  return Buffer.from(`untrusted comment: a test\n${signed}\ntrusted comment: a test\n`).toString("base64");
};

let folder;
test.beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "latest-"));
  for (const name of downloads) {
    writeFileSync(join(folder, name), "");
    writeFileSync(join(folder, `${name}.sig`), signature(number));
  }
});
test.afterEach(() => rmSync(folder, { recursive: true }));

const run = (...args) => execFileSync(process.execPath, [at("../scripts/latest.mjs"), ...args], { encoding: "utf8", stdio: "pipe" });

test("each kind of computer is given its own signed download", () => {
  run(tag, folder);
  const latest = JSON.parse(readFileSync(join(folder, "latest.json"), "utf8"));
  const from = `https://github.com/roenyourboat/overlay-app/releases/download/${tag}/`;
  expect(latest.version).toBe(version);
  expect(latest.platforms).toEqual({
    "darwin-aarch64": { url: from + downloads[0], signature: signature(number) },
    "darwin-x86_64": { url: from + downloads[1], signature: signature(number) },
    "windows-x86_64": { url: from + downloads[2], signature: signature(number) },
  });
});

test("a tag that isn't the app's version is refused, before anything is built", () => {
  run(tag);
  expect(() => run("v99.0.0")).toThrow(/v99\.0\.0 is not/);
});

test("a missing download stops the release", () => {
  rmSync(join(folder, downloads[1]));
  expect(() => run(tag, folder)).toThrow(/Overlay_x64\.app\.tar\.gz/);
});

test("a download signed with another key stops the release", () => {
  writeFileSync(join(folder, `${downloads[2]}.sig`), signature(Buffer.alloc(8, 1)));
  expect(() => run(tag, folder)).toThrow(/another key/);
});
