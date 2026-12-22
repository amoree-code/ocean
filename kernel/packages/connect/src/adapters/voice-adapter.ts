import type { CapabilityAdapter } from "../capability/adapter.js";
import { expectRecord } from "./owned-directory.js";

// `spec` for a voice: a speech server the owner already runs on this Mac. Ocean installs and
// launches nothing for it; the installed lock entry is the whole registration, and the companion
// reads it through `GET /voices`.
export type VoiceSpec = {
  slot: "tts";
  url: string;
  protocol: "openai" | "piper";
  languages: ("ar" | "en")[];
  voice?: string;
};

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

// What is spoken may be private, so only a server on this machine is ever accepted.
export function loopbackUrl(value: unknown): string {
  let url: URL | undefined;
  try {
    url = new URL(String(value));
  } catch {
    url = undefined;
  }
  if (
    url?.protocol !== "http:" ||
    !LOOPBACK.has(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      "a voice server address must be a plain http URL on this computer, such as http://127.0.0.1:5000",
    );
  return url.href.replace(/\/+$/, "");
}

export function parseVoiceSpec(spec: unknown): VoiceSpec {
  const record = expectRecord(spec, "voice spec");
  if (record.slot !== "tts") throw new Error("voice spec.slot must be tts");
  if (record.protocol !== "openai" && record.protocol !== "piper")
    throw new Error("voice spec.protocol must be openai or piper");
  const languages = Array.isArray(record.languages) ? record.languages : [];
  if (
    !languages.length ||
    !languages.every((item) => item === "ar" || item === "en")
  )
    throw new Error("voice spec.languages must be ar, en or both");
  const voice = record.voice;
  if (voice !== undefined && !/^[A-Za-z0-9._-]{1,80}$/.test(String(voice)))
    throw new Error("voice spec.voice must be a plain voice name");
  return {
    slot: "tts",
    url: loopbackUrl(record.url),
    protocol: record.protocol,
    languages: [...new Set(languages)] as VoiceSpec["languages"],
    ...(voice === undefined ? {} : { voice: String(voice) }),
  };
}

export function createVoiceAdapter(): CapabilityAdapter<VoiceSpec> {
  return {
    kind: "voice",
    parseSpec: parseVoiceSpec,
    async install() {},
    inspect: async () => [],
    async uninstall() {},
  };
}
