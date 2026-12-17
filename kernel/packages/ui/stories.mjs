// Story page: the real renderer (dist/ui.js) in each state and theme, with made-up data.
//   node packages/ui/build.mjs && node packages/ui/stories.mjs   -> dist/stories.html
// Open dist/stories.html; ?story=busy&theme=paper shows one combination full size, &page=work a page, &app=1 the Tide Home as Obsidian shows it.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(join(root, f), "utf8");
// Only "</script" can end the tag early; a wider escape breaks regex literals in the bundle.
const inline = (text) => text.replaceAll("</script", "<\\/script");

const page = () => {
  const now = Date.now();
  const iso = (minutes) => new Date(now + minutes * 60000).toISOString();
  const calm = {
    now,
    apiMs: 12,
    status: { service: { running: true } },
    health: { report: { status: "ok", generatedAt: iso(-5), findings: [] } },
    queue: { items: [] },
    actions: { items: [] },
    rules: { items: [] },
    pause: { paused: false },
    runs: { runs: [] },
    profiles: [{ name: "developer" }, { name: "marketing" }],
    schedule: [],
    cap: 5,
    cost: { requests: 0, days: [], byClient: [] },
    tasks: [],
    projectCount: 0,
    activity: null,
  };
  const busy = {
    ...calm,
    queue: {
      items: [
        {
          actionId: "story-1",
          queuedAt: iso(-2),
          action: {
            op: "send_email",
            target: "a new recipient",
            profile: "marketing",
            reversible: false,
            money: false,
            newRecipient: true,
            confidence: 0.9,
          },
        },
      ],
    },
    runs: {
      runs: [
        {
          runId: "story-run",
          label: "weekly review",
          profile: "developer",
          state: "running",
          startedAt: iso(-3),
          costUsd: 0.12,
        },
      ],
    },
    schedule: [
      {
        id: "brief",
        key: "morning brief",
        profile: "personal",
        enabled: true,
        nextRunAt: iso(600),
        intervalMs: 86400000,
      },
    ],
    cost: {
      requests: 42,
      days: Array.from({ length: 14 }, (_, i) => ({
        key: `d${i}`,
        cost: (i % 5) / 4,
      })),
      byClient: [{ key: "claude-code", cost: 3.1 }],
    },
    tasks: ["active", "in-qa", "todo", "done"].map((state, i) => ({
      id: `T-00${i}`,
      title: `A sample task that is ${state}, with a title long enough to cut`,
      state,
      project: "sample",
      path: "sample.md",
      updatedMs: now - i * 3600000,
    })),
    projectCount: 1,
    recent: [
      {
        path: "Design review.md",
        name: "Design review",
        mtime: now - 12 * 60000,
      },
      {
        path: "Release checklist.md",
        name: "Release checklist",
        mtime: now - 30 * 3600000,
      },
    ],
  };
  const stories = {
    busy,
    calm,
    offline: {
      ...calm,
      apiMs: null,
      status: null,
      health: null,
      queue: null,
      runs: null,
      actions: null,
      rules: null,
      pause: null,
      schedule: null,
      cost: null,
      profiles: [],
    },
    paused: { ...busy, pause: { paused: true, reason: "paused by the owner" } },
    loading: {
      ...calm,
      health: null,
      healthPending: true,
      cost: null,
      costPending: true,
    },
  };

  const query = new URLSearchParams(location.search);
  const only = query.get("story");
  const themes = query.get("theme")
    ? [query.get("theme")]
    : ["dark", "paper", "contrast"];
  for (const name of only ? [only] : Object.keys(stories)) {
    for (const theme of themes) {
      const title = document.createElement("h2");
      title.textContent = `${name} · ${theme}`;
      const host = document.createElement("div");
      host.className = "story";
      host.dataset.theme = theme;
      host.dataset.motion = "reduce";
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = `<style>${window.STORY_CSS}</style><div style="height:100%">${window.OceanHome.renderHome({ ...stories[name], theme, letterCase: "sentence", page: query.get("page"), app: query.get("app") ? { ask: false, askKeys: "", talkKeys: "" } : null }, null, false, [])}</div>`;
      document.body.append(title, host);
    }
  }
};

const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Ocean UI stories</title>
<style>body{margin:0;padding:16px;background:#777;font:13px system-ui}h2{margin:16px 0 8px;color:#fff}.story{display:block;width:1440px;height:900px}</style>
<body>
<script>${inline(read("dist/ui.js"))}</script>
<script>window.STORY_CSS = ${inline(JSON.stringify(read("dist/ui.css")))};</script>
<script>(${page})();</script>
</body></html>
`;
writeFileSync(join(root, "dist/stories.html"), html);
console.log(`ui: built ${join(root, "dist/stories.html")}`);
