import { readFile } from "node:fs/promises";
import { parseDocument } from "yaml";
import { assertProfileName } from "../domain/profiles/profile.js";
import { atomicWrite } from "../shared/fs-utils.js";
import { listProfileEntries, type ProfileEntry } from "./profile-files.js";

// `ocean adopt register` lists an adopted capability in the profiles the owner chose (T-368). It
// changes one list in a profile's frontmatter and nothing else: the rest of the frontmatter keeps
// its comments and formatting (the owner edits these files in Obsidian), the body is copied
// byte for byte, and only the named profile is written, never one it extends.

const FENCE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

export type ScopedField = "skills" | "mcp";

// The file of a profile that can take a list entry, or a reason it cannot. Used before anything
// is installed, so a typo in a profile name stops the whole registration, not half of it.
export async function editableProfile(name: string): Promise<ProfileEntry> {
  assertProfileName(name);
  const entries = (await listProfileEntries()).filter(
    (entry) => entry.name === name,
  );
  if (!entries.length) throw new Error(`no profile named ${name}`);
  if (entries.length > 1)
    throw new Error(
      `profile ${name} exists in more than one form; resolve that first (ocean profiles doctor)`,
    );
  const [entry] = entries;
  if (entry.format !== "md")
    throw new Error(
      `profile ${name} is a ${entry.format} profile; only Markdown profiles (bridge/profiles/${name}.md) can be edited here`,
    );
  return entry;
}

function split(source: string, file: string) {
  const match = FENCE.exec(source.replace(/^﻿/, ""));
  if (!match) throw new Error(`Profile ${file} has no frontmatter block`);
  return { frontmatter: match[1] ?? "", rest: source.slice(match[0].length) };
}

// Adds `value` to the `field` list of the profile; false when it was already there.
export async function addToProfileList(
  name: string,
  field: ScopedField,
  value: string,
): Promise<{ file: string; added: boolean }> {
  const { file } = await editableProfile(name);
  const source = await readFile(file, "utf8");
  const { frontmatter, rest } = split(source, name);
  const doc = parseDocument(frontmatter);
  if (doc.errors.length)
    throw new Error(`Invalid profile frontmatter in ${name}`);
  const current = doc.get(field, true);
  if (current === undefined || current === null) {
    doc.set(field, doc.createNode([value]));
  } else if (
    typeof current === "object" &&
    "items" in current &&
    Array.isArray((current as { items: unknown[] }).items)
  ) {
    const items = (current as { items: { value?: unknown }[] }).items;
    if (items.some((item) => item?.value === value))
      return { file, added: false };
    doc.addIn([field], value);
  } else throw new Error(`profile ${name}: ${field} is not a list`);
  const fence = source.startsWith("---\r\n") ? "\r\n" : "\n";
  const written = `---${fence}${doc.toString({ lineWidth: 0 }).trimEnd()}${fence}---${fence}${rest}`;
  await atomicWrite(file, written);
  return { file, added: true };
}

// Takes `value` out of the `field` list of the profile; false when it was not there. Same care as
// the add: comments elsewhere and the body stay as they were.
export async function removeFromProfileList(
  name: string,
  field: ScopedField,
  value: string,
): Promise<{ file: string; removed: boolean }> {
  const { file } = await editableProfile(name);
  const source = await readFile(file, "utf8");
  const { frontmatter, rest } = split(source, name);
  const doc = parseDocument(frontmatter);
  if (doc.errors.length)
    throw new Error(`Invalid profile frontmatter in ${name}`);
  const current = doc.get(field, true);
  const items =
    current && typeof current === "object" && "items" in current
      ? (current as { items: { value?: unknown }[] }).items
      : undefined;
  if (!Array.isArray(items)) return { file, removed: false };
  const index = items.findIndex((item) => item?.value === value);
  if (index < 0) return { file, removed: false };
  doc.deleteIn([field, index]);
  const fence = source.startsWith("---\r\n") ? "\r\n" : "\n";
  const written = `---${fence}${doc.toString({ lineWidth: 0 }).trimEnd()}${fence}---${fence}${rest}`;
  await atomicWrite(file, written);
  return { file, removed: true };
}

// Every value of `field` across all profiles that load; for "is this adopted capability listed".
export async function listedInProfiles(
  field: ScopedField,
): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  for (const entry of await listProfileEntries()) {
    if (entry.format !== "md") continue;
    let list: unknown;
    try {
      const { frontmatter } = split(
        await readFile(entry.file, "utf8"),
        entry.name,
      );
      list = parseDocument(frontmatter).get(field);
    } catch {
      continue;
    }
    const values =
      list && typeof list === "object" && "toJSON" in list
        ? (list as { toJSON(): unknown }).toJSON()
        : list;
    if (!Array.isArray(values)) continue;
    for (const value of values)
      if (typeof value === "string")
        found.set(value, [...(found.get(value) ?? []), entry.name]);
  }
  return found;
}
