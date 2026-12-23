/*
 * Mrfqy Terminal: bundled plugins ship text that names the upstream product.
 * After a plugin is unpacked, this rewrites the product name in what people
 * read (manifest author and description, locale strings). Code, ids, keys,
 * header names and repository links are left alone.
 */
const fs = require("node:fs");
const path = require("node:path");

const PRODUCT = "Mrfqy Terminal";
const AUTHOR = "Mrfqy";
// Whole word only, so ids like "termix-plugin" and "X-Termix-*" are untouched.
const NAME = /(?<![\w-])Termix(?![\w-])/g;

function rename(text) {
  return typeof text === "string" ? text.replace(NAME, PRODUCT) : text;
}

function renameValues(value) {
  if (typeof value === "string") return rename(value);
  if (Array.isArray(value)) return value.map(renameValues);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = renameValues(v);
    return out;
  }
  return value;
}

function rewriteJson(file, change) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  const next = change(data);
  const before = JSON.stringify(data);
  const after = JSON.stringify(next);
  if (before === after) return false;
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  return true;
}

function localeFiles(dir) {
  const root = path.join(dir, "locales");
  if (!fs.existsSync(root)) return [];
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".json") && entry.name !== "translations-lock.json") out.push(full);
    }
  };
  walk(root);
  return out;
}

/** Renames the product in one unpacked plugin. Returns files changed. */
function brandPlugin(dir) {
  let changed = 0;
  const manifest = path.join(dir, "manifest.json");
  if (fs.existsSync(manifest)) {
    const did = rewriteJson(manifest, (m) => {
      const next = { ...m };
      if (next.author && typeof next.author === "object" && next.author.name === "Termix") {
        next.author = { ...next.author, name: AUTHOR };
      } else if (next.author === "Termix") {
        next.author = AUTHOR;
      }
      for (const key of ["description", "displayName", "title"]) {
        if (typeof next[key] === "string") next[key] = rename(next[key]);
      }
      return next;
    });
    if (did) changed++;
  }
  for (const file of localeFiles(dir)) if (rewriteJson(file, renameValues)) changed++;
  return changed;
}

module.exports = { brandPlugin, rename };
