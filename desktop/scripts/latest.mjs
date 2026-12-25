// Writes latest.json, which tells installed copies of the app where the newest version is.
//   node scripts/latest.mjs v0.1.0           checks only that the tag is the app's version
//   node scripts/latest.mjs v0.1.0 folder    also writes folder/latest.json
import { accessSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [tag, folder] = process.argv.slice(2);
const { version, plugins } = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
const { pubkey, endpoints } = plugins.updater;

if (tag !== `v${version}`) throw new Error(`${tag} is not v${version}, the version in tauri.conf.json`);

// Which key a public key or a signature belongs to: 8 bytes, after 2 that name the method.
const keyNumber = (file) => {
  const [, line] = Buffer.from(file, "base64").toString().split("\n");
  return Buffer.from(line, "base64").toString("hex", 2, 10);
};

function download(name) {
  accessSync(join(folder, name));
  const signature = readFileSync(join(folder, `${name}.sig`), "utf8").trim();
  // Every installed copy would refuse it.
  if (keyNumber(signature) !== keyNumber(pubkey)) throw new Error(`${name} is signed with another key than the app's`);
  return { url: endpoints[0].replace("latest/download/latest.json", `download/${tag}/${name}`), signature };
}

if (folder) {
  const platforms = {
    "darwin-aarch64": download("Overlay_aarch64.app.tar.gz"),
    "darwin-x86_64": download("Overlay_x64.app.tar.gz"),
    "windows-x86_64": download(`Overlay_${version}_x64-setup.exe`),
  };
  writeFileSync(join(folder, "latest.json"), JSON.stringify({ version, pub_date: new Date().toISOString(), platforms }, null, 2));
}
