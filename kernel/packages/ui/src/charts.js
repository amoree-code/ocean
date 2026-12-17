// Profile icons and the small charts. Pure markup from real numbers: no data, no chart.

// One glyph per icon name, on a 24px grid.
const GLYPHS = {
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  code: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/>',
  layout:
    '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 10h18M10 10v10"/>',
  server:
    '<rect x="4" y="4" width="16" height="7" rx="2"/><rect x="4" y="13" width="16" height="7" rx="2"/><path d="M8 7.5h.01M8 16.5h.01"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  horn: '<path d="M3 11v3l13 5V6L3 11zM19 9a4 4 0 0 1 0 7"/>',
  pen: '<path d="M4 20l4-1L20 7l-3-3L5 16z"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="M15 9l-2 4-4 2 2-4z"/>',
  map: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  diff: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 9v12M18 15V9a3 3 0 0 0-3-3h-4M13 3l-3 3 3 3"/>',
  flask:
    '<path d="M9 3h6M10 3v6L5 19a1 1 0 0 0 1 2h12a1 1 0 0 0 1-2l-5-10V3"/>',
  bug: '<path d="M8 9a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0zM4 8l4 3M20 8l-4 3M4 18l4-3M20 18l-4-3M3 13h5M16 13h5"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="3"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  shield: '<path d="M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z"/>',
  rocket:
    '<path d="M12 3c4 2 6 6 5 11l-3 3h-4l-3-3C6 9 8 5 12 3zM9 17l-3 4M15 17l3 4"/>',
  book: '<path d="M4 5a3 3 0 0 1 3-2h13v15H7a3 3 0 0 0-3 3z"/>',
  spark: '<path d="M12 3l2 7 7 2-7 2-2 7-2-7-7-2 7-2z"/>',
  wave: '<path d="M2 12c3-6 5-6 8 0s5 6 8 0l4-3"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5zM3 13l9 5 9-5"/>',
};
// name -> [glyph, gradient start, gradient end]
const PROFILE_LOOKS = {
  analysis: ["chart", "#e0902f", "#8a4d0e"],
  backend: ["server", "#2f9e77", "#14573f"],
  base: ["layers", "#6b7a99", "#343f57"],
  "code-review": ["diff", "#6a9f2f", "#36570f"],
  default: ["user", "#3b82a0", "#1f4e6b"],
  developer: ["code", "#3f7bff", "#23419c"],
  devops: ["rocket", "#c77b30", "#6e3d10"],
  "docs-office": ["book", "#4a8fd0", "#1f4c78"],
  frontend: ["layout", "#9a6bff", "#553399"],
  learning: ["spark", "#b0902a", "#63500c"],
  "marketing-ads": ["horn", "#e8607a", "#8f2944"],
  "marketing-content-seo": ["pen", "#d4589f", "#7c2459"],
  "ocean-ops": ["wave", "#7c5cff", "#3d239c"],
  "product-strategy": ["map", "#3f9f9f", "#1a5757"],
  "qa-testing": ["flask", "#12a594", "#08594f"],
  researcher: ["search", "#2aa7c7", "#10617a"],
  reviewer: ["check", "#4f9f55", "#1f5724"],
  security: ["lock", "#7c8696", "#3a4252"],
  "security-auditor": ["shield", "#8a7c96", "#463a52"],
  strategist: ["compass", "#5f73e6", "#2c3a8c"],
  tester: ["bug", "#cf5b45", "#7a2a1b"],
};
function profileLook(name) {
  if (Object.hasOwn(PROFILE_LOOKS, name)) return PROFILE_LOOKS[name];
  // A profile of the user's own: the person glyph in a colour that stays the same for its name.
  const hue = [...String(name)].reduce(
    (h, c) => (h * 31 + c.charCodeAt(0)) % 360,
    7,
  );
  return ["user", `hsl(${hue} 50% 50%)`, `hsl(${hue} 55% 28%)`];
}
const WORDS = { devops: "DevOps", qa: "QA", seo: "SEO" };
const profileTitle = (name) =>
  String(name)
    .split("-")
    .map((w, i) =>
      Object.hasOwn(WORDS, w)
        ? WORDS[w]
        : i
          ? w
          : w.charAt(0).toUpperCase() + w.slice(1),
    )
    .join(" ");
const profileIcon = (name, cls = "") => {
  const [glyph, from, to] = profileLook(name);
  return `<span class="pi${cls ? " " + cls : ""}" aria-hidden="true" style="background:linear-gradient(150deg,${from},${to})"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${GLYPHS[glyph]}</svg></span>`;
};

// The last n local days, oldest first, as [start, end) in ms.
function lastDays(now, n) {
  const d = new Date(now);
  const at = (back) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime();
  return Array.from({ length: n }, (_, i) => [at(n - 1 - i), at(n - 2 - i)]);
}
const countPerDay = (times, days) =>
  days.map(([a, b]) => times.filter((t) => t >= a && t < b).length);
const WEEKDAY = ["S", "M", "T", "W", "T", "F", "S"];
const dayLetters = (days) => days.map(([a]) => WEEKDAY[new Date(a).getDay()]);

function areaChart(values, label) {
  const W = 300,
    H = 90;
  const max = Math.max(...values, 1);
  const line = values
    .map(
      (v, i) =>
        `${i ? "L" : "M"}${((i * W) / Math.max(1, values.length - 1)).toFixed(1)} ${(H - 3 - (v / max) * (H - 12)).toFixed(1)}`,
    )
    .join(" ");
  const grid = [0.25, 0.5, 0.75]
    .map((f) => `<path class="g" d="M0 ${H * f}H${W}"/>`)
    .join("");
  return `<svg class="area" role="img" aria-label="${label}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${grid}<path class="f" d="${line} L${W} ${H} L0 ${H}Z"/><path class="l" d="${line}"/></svg>`;
}
// Bars are HTML, so the day letters keep their size at any width.
function barChart(values, labels, label, format = String) {
  const max = Math.max(...values, 0);
  return `<div class="bars" role="img" aria-label="${label}: ${values.map(format).join(", ")}">${values
    .map(
      (v, i) =>
        `<div title="${format(v)}"><span><i${v ? "" : ' class="z"'} style="height:${v ? Math.max(6, Math.round((v / max) * 100)) : 0}%"></i></span><small>${labels[i]}</small></div>`,
    )
    .join("")}</div>`;
}
// parts: [label, count, colour]
function donutChart(parts, total, label) {
  let off = 25;
  const arcs = parts
    .filter(([, n]) => n > 0)
    .map(([, n, colour]) => {
      const pct = (n / total) * 100;
      const arc = `<circle cx="21" cy="21" r="15.9" style="stroke:${colour}" stroke-dasharray="${pct.toFixed(2)} ${(100 - pct).toFixed(2)}" stroke-dashoffset="${off.toFixed(2)}"/>`;
      off -= pct;
      return arc;
    })
    .join("");
  return `<div class="donut"><svg role="img" aria-label="${label}" viewBox="0 0 42 42"><circle class="t" cx="21" cy="21" r="15.9"/>${arcs}<text x="21" y="24.5">${total}</text></svg><ul>${parts.map(([name, n, colour]) => `<li><s style="background:${colour}"></s>${n} ${name}</li>`).join("")}</ul></div>`;
}
