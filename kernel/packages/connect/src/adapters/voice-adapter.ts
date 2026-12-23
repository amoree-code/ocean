import type { CapabilityAdapter } from "../capability/adapter.js";
import { expectRecord } from "./owned-directory.js";

// `spec` for a voice: a speech server (text to speech, or speech to text) the owner already runs
// on this Mac. Ocean installs and
// launches nothing for it; the installed lock entry is the whole registration, and the companion
// reads it through `GET /voices`.
export type VoiceSpec = {
  slot: "tts" | "stt";
  url: string;
  // tts: openai or piper. stt: openai or whisper (the whisper.cpp server).
  protocol: "openai" | "piper" | "whisper";
  languages: ("ar" | "en")[];
  // tts only: a voice name the server knows.
  voice?: string;
  // stt only: the model an OpenAI-style server is asked for, such as "org/name".
  model?: string;
};

const PROTOCOLS = { tts: ["openai", "piper"], stt: ["openai", "whisper"] };

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

// What is spoken or heard may be private, so only a server on this machine is ever accepted.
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
  const slot = record.slot;
  if (slot !== "tts" && slot !== "stt")
    throw new Error("voice spec.slot must be tts or stt");
  const protocol = String(record.protocol);
  if (!PROTOCOLS[slot].includes(protocol))
    throw new Error(
      `voice spec.protocol must be ${PROTOCOLS[slot].join(" or ")} for ${slot}`,
    );
  const languages = Array.isArray(record.languages) ? record.languages : [];
  if (
    !languages.length ||
    !languages.every((item) => item === "ar" || item === "en")
  )
    throw new Error("voice spec.languages must be ar, en or both");
  const voice = record.voice;
  if (voice !== undefined && !/^[A-Za-z0-9._-]{1,80}$/.test(String(voice)))
    throw new Error("voice spec.voice must be a plain voice name");
  const model = record.model;
  if (model !== undefined && !/^[A-Za-z0-9._/-]{1,160}$/.test(String(model)))
    throw new Error("voice spec.model must be a plain model name");
  if (slot === "stt" && voice !== undefined)
    throw new Error("--voice only applies to text to speech");
  if (slot === "tts" && model !== undefined)
    throw new Error("--model only applies to speech to text");
  return {
    slot,
    url: loopbackUrl(record.url),
    protocol: protocol as VoiceSpec["protocol"],
    languages: [...new Set(languages)] as VoiceSpec["languages"],
    ...(voice === undefined ? {} : { voice: String(voice) }),
    ...(model === undefined ? {} : { model: String(model) }),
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
