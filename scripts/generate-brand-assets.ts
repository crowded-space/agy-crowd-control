#!/usr/bin/env bun
/**
 * Deterministic Brand Asset Generator for Crowd Control (`agy-crowd-control`)
 *
 * Uses the canonical `assets/corvid-sigil.svg` path + Crowded-Sans v1 vector
 * typography to emit a 100% consistent, zero-external-font SVG identity suite
 * aligned with sister project `crowded-space/CrowdOS`:
 *
 *   - assets/logo.svg               (256x256 Antigravity plugin app icon — obsidian squircle)
 *   - assets/logo-circle.svg        (256x256 obsidian circle badge)
 *   - assets/logo-indigo.svg        (256x256 signature #635BFF electric indigo badge)
 *   - assets/wordmark.svg           (Crowd Control horizontal wordmark — dark backgrounds)
 *   - assets/wordmark-light.svg     (Crowd Control horizontal wordmark — light backgrounds)
 *   - assets/banner-horizontal.svg  (1200x320 README hero banner — horizontal lockup)
 *   - assets/logo-stacked.svg       (512x512 stacked vertical lockup)
 *   - assets/social-preview.svg     (1280x640 GitHub 2:1 OpenGraph social preview)
 *   - assets/brand-sheet.svg        (1280x860 complete 9-panel brand identity sheet)
 *
 * Usage:
 *   bun run scripts/generate-brand-assets.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const ASSETS_DIR = path.join(REPO_ROOT, "assets");

const BRAND = {
  black: "#000000",
  obsidian: "#090910",
  surface: "#0F0F18",
  border: "#222230",
  borderLight: "#2D2D42",
  white: "#FFFFFF",
  offWhite: "#E8E8F0",
  ink: "#0A0A12",
  muted: "#8C92A4",
  dim: "#62687A",
  accent: "#635BFF",
  accentBright: "#7D76FF",
  accentDeep: "#4B43E6",
};

interface GlyphDef {
  d: string;
  width: number;
  advance: number;
}

/**
 * Crowded-Sans v1 exact vector glyph definitions.
 * Cap height: y = 18..86 (68u), x-height: y = 38..86 (48u), descender: y = 104, stroke-width: 9.5
 */
const CROWDED_SANS: Record<string, GlyphDef> = {
  // Uppercase
  A: { d: "M 4,86 L 28,18 H 40 L 64,86 M 13,62 H 55", width: 68, advance: 88 },
  B: { d: "M 0,86 V 18 H 46 Q 62,18 62,34.5 Q 62,51 46,51 H 0 M 46,51 H 48 Q 66,51 66,68.5 Q 66,86 48,86 H 0", width: 66, advance: 88 },
  C: { d: "M 68,18 H 18 Q 0,18 0,36 V 68 Q 0,86 18,86 H 68", width: 68, advance: 90 },
  D: { d: "M 0,18 H 48 Q 68,18 68,38 V 66 Q 68,86 48,86 H 0 Z", width: 68, advance: 90 },
  E: { d: "M 60,18 H 0 V 86 H 60 M 0,52 H 50", width: 60, advance: 82 },
  F: { d: "M 58,18 H 0 V 86 M 0,52 H 48", width: 58, advance: 78 },
  G: { d: "M 68,18 H 18 Q 0,18 0,36 V 68 Q 0,86 18,86 H 52 Q 70,86 70,68 V 52 H 38", width: 70, advance: 92 },
  H: { d: "M 0,18 V 86 M 64,18 V 86 M 0,52 H 64", width: 64, advance: 86 },
  I: { d: "M 6,18 V 86", width: 12, advance: 34 },
  J: { d: "M 56,18 V 68 Q 56,86 38,86 H 16 Q 0,86 0,70", width: 56, advance: 78 },
  K: { d: "M 0,18 V 86 M 62,18 L 14,52 L 64,86 M 0,52 H 14", width: 64, advance: 86 },
  L: { d: "M 0,18 V 86 H 56", width: 56, advance: 76 },
  M: { d: "M 0,86 V 18 H 10 L 38,68 L 66,18 H 76 V 86", width: 76, advance: 98 },
  N: { d: "M 0,86 V 18 H 8 L 58,86 H 66 V 18", width: 66, advance: 88 },
  O: { d: "M 18,18 H 52 Q 70,18 70,36 V 68 Q 70,86 52,86 H 18 Q 0,86 0,68 V 36 Q 0,18 18,18 Z", width: 70, advance: 92 },
  P: { d: "M 0,86 V 18 H 46 Q 64,18 64,36 Q 64,54 46,54 H 0", width: 64, advance: 86 },
  Q: { d: "M 18,18 H 52 Q 70,18 70,36 V 68 Q 70,86 52,86 H 18 Q 0,86 0,68 V 36 Q 0,18 18,18 Z M 46,66 L 72,92", width: 72, advance: 94 },
  R: { d: "M 0,86 V 18 H 46 Q 64,18 64,35 Q 64,52 46,52 H 0 M 42,52 H 48 Q 64,52 64,68 V 86", width: 64, advance: 86 },
  S: { d: "M 64,18 H 18 Q 0,18 0,35 Q 0,52 18,52 H 48 Q 66,52 66,69 Q 66,86 48,86 H 2", width: 66, advance: 88 },
  T: { d: "M 0,18 H 64 M 32,18 V 86", width: 64, advance: 82 },
  U: { d: "M 0,18 V 68 Q 0,86 18,86 H 48 Q 66,86 66,68 V 18", width: 66, advance: 88 },
  V: { d: "M 2,18 L 29,86 H 39 L 66,18", width: 68, advance: 88 },
  W: { d: "M 2,18 L 20,86 H 28 L 43,34 L 58,86 H 66 L 84,18", width: 86, advance: 106 },
  X: { d: "M 4,18 L 60,86 M 60,18 L 4,86", width: 64, advance: 86 },
  Y: { d: "M 2,18 L 33,54 L 64,18 M 33,54 V 86", width: 66, advance: 86 },
  Z: { d: "M 2,18 H 62 L 2,86 H 62", width: 64, advance: 86 },

  // Lowercase
  a: { d: "M 8,38 H 41 Q 56,38 56,53 V 86 H 15 Q 0,86 0,74 Q 0,62 15,62 H 56", width: 56, advance: 78 },
  b: { d: "M 0,18 V 71 Q 0,86 15,86 H 43 Q 58,86 58,71 V 53 Q 58,38 43,38 H 0", width: 58, advance: 80 },
  c: { d: "M 54,38 H 15 Q 0,38 0,53 V 71 Q 0,86 15,86 H 54", width: 54, advance: 76 },
  d: { d: "M 58,18 V 71 Q 58,86 43,86 H 15 Q 0,86 0,71 V 53 Q 0,38 15,38 H 58", width: 58, advance: 80 },
  e: { d: "M 54,86 H 15 Q 0,86 0,71 V 53 Q 0,38 15,38 H 41 Q 56,38 56,53 V 62 H 0", width: 56, advance: 78 },
  f: { d: "M 40,18 H 24 Q 10,18 10,32 V 86 M 0,38 H 36", width: 40, advance: 58 },
  g: { d: "M 58,38 H 15 Q 0,38 0,53 V 71 Q 0,86 15,86 H 58 M 58,38 V 89 Q 58,104 43,104 H 8", width: 58, advance: 80 },
  h: { d: "M 0,18 V 86 M 0,38 H 41 Q 56,38 56,53 V 86", width: 56, advance: 78 },
  i: { d: "M 6,38 V 86 M 6,18 V 27", width: 12, advance: 30 },
  j: { d: "M 28,38 V 89 Q 28,104 13,104 H 0 M 28,18 V 27", width: 28, advance: 48 },
  k: { d: "M 0,18 V 86 M 52,38 L 12,62 L 54,86 M 0,62 H 12", width: 54, advance: 74 },
  l: { d: "M 4,18 V 73 Q 4,86 17,86 H 24", width: 24, advance: 42 },
  m: { d: "M 0,86 V 38 H 71 Q 86,38 86,53 V 86 M 43,38 V 86", width: 86, advance: 108 },
  n: { d: "M 0,86 V 38 H 41 Q 56,38 56,53 V 86", width: 56, advance: 78 },
  o: { d: "M 15,38 H 43 Q 58,38 58,53 V 71 Q 58,86 43,86 H 15 Q 0,86 0,71 V 53 Q 0,38 15,38 Z", width: 58, advance: 80 },
  p: { d: "M 0,104 V 38 H 43 Q 58,38 58,53 V 71 Q 58,86 43,86 H 0", width: 58, advance: 80 },
  q: { d: "M 58,104 V 38 H 15 Q 0,38 0,53 V 71 Q 0,86 15,86 H 58", width: 58, advance: 80 },
  r: { d: "M 0,86 V 53 Q 0,38 15,38 H 42", width: 42, advance: 58 },
  s: { d: "M 52,38 H 14 Q 0,38 0,50 Q 0,62 14,62 H 40 Q 54,62 54,74 Q 54,86 40,86 H 2", width: 54, advance: 76 },
  t: { d: "M 12,18 V 73 Q 12,86 25,86 H 40 M 0,38 H 38", width: 40, advance: 58 },
  u: { d: "M 0,38 V 71 Q 0,86 15,86 H 56 V 38", width: 56, advance: 78 },
  v: { d: "M 2,38 L 24,86 H 32 L 54,38", width: 56, advance: 76 },
  w: { d: "M 2,38 L 18,86 H 24 L 39,42 L 54,86 H 60 L 76,38", width: 78, advance: 98 },
  x: { d: "M 2,38 L 50,86 M 50,38 L 2,86", width: 52, advance: 72 },
  y: { d: "M 0,38 V 71 Q 0,86 15,86 H 56 M 56,38 V 89 Q 56,104 41,104 H 8", width: 56, advance: 78 },
  z: { d: "M 2,38 H 50 L 2,86 H 50", width: 52, advance: 74 },
};

function loadCorvidSigilPath(): string {
  const raw = readFileSync(path.join(ASSETS_DIR, "corvid-sigil.svg"), "utf8");
  const m = raw.match(/d="([\s\S]*?)"/);
  if (!m) throw new Error("Failed to extract path from assets/corvid-sigil.svg");
  return m[1].replace(/\s+/g, " ").trim();
}

const CORVID_PATH = loadCorvidSigilPath();
// Exact path bounds of assets/corvid-sigil.svg: x=125..715 (w=590, cx=420), y=183..862 (h=679, cy=522.5)
const SIGIL_BOUNDS = { minX: 125, maxX: 715, width: 590, cx: 420, minY: 183, maxY: 862, height: 679, cy: 522.5 };

function renderSigilAt(opts: {
  cx: number;
  cy: number;
  height: number;
  fill?: string;
  filter?: string;
}): string {
  const scale = opts.height / SIGIL_BOUNDS.height;
  const tx = Number((opts.cx - SIGIL_BOUNDS.cx * scale).toFixed(2));
  const ty = Number((opts.cy - SIGIL_BOUNDS.cy * scale).toFixed(2));
  const fill = opts.fill ?? BRAND.white;
  const filterAttr = opts.filter ? ` filter="url(#${opts.filter})"` : "";
  return `<g transform="translate(${tx}, ${ty}) scale(${scale.toFixed(5)})"${filterAttr}><path fill="${fill}" fill-rule="evenodd" d="${CORVID_PATH}" /></g>`;
}

interface WordmarkOptions {
  text: string;
  accentIndices?: number[];
  stroke?: string;
  accentStroke?: string;
  strokeWidth?: number;
  wordGap?: number;
  letterTrackingDelta?: number;
}

function measureAndBuildWordmark(opts: WordmarkOptions): {
  paths: string[];
  width: number;
  capTop: number;
  baseline: number;
} {
  const accentSet = new Set(opts.accentIndices ?? []);
  const wordGap = opts.wordGap ?? 34; // added on top of preceding glyph's advance (e.g. d: 58+22 + 34 = 114 -> exact match to Crowd Control 326->440!)
  const extraTrack = opts.letterTrackingDelta ?? 0;

  let cursorX = 0;
  let maxX = 0;
  const paths: string[] = [];

  for (let i = 0; i < opts.text.length; i++) {
    const ch = opts.text[i];
    if (ch === " ") {
      cursorX += wordGap;
      continue;
    }
    const g = CROWDED_SANS[ch];
    if (!g) throw new Error(`Unsupported Crowded-Sans character: "${ch}"`);
    const strokeAttr = accentSet.has(i) ? ` stroke="${opts.accentStroke ?? BRAND.accent}"` : "";
    paths.push(`    <path transform="translate(${cursorX},0)"${strokeAttr} d="${g.d}" />`);
    maxX = Math.max(maxX, cursorX + g.width);
    cursorX += g.advance + extraTrack;
  }

  return {
    paths,
    width: maxX,
    capTop: 18,
    baseline: 86,
  };
}

function renderWordmarkGroup(opts: WordmarkOptions & {
  x: number;
  y: number;
  scale: number;
  align?: "left" | "center";
}): { svg: string; scaledWidth: number; scaledHeight: number } {
  const built = measureAndBuildWordmark(opts);
  const scaledWidth = built.width * opts.scale;
  const scaledHeight = (built.baseline - built.capTop) * opts.scale;
  const tx = opts.align === "center" ? opts.x - scaledWidth / 2 : opts.x;
  const ty = opts.y - built.capTop * opts.scale;

  const svg = [
    `<g fill="none" stroke="${opts.stroke ?? BRAND.white}" stroke-width="${opts.strokeWidth ?? 9.5}" stroke-linecap="butt" stroke-linejoin="round" transform="translate(${tx.toFixed(2)}, ${ty.toFixed(2)}) scale(${opts.scale.toFixed(5)})">`,
    ...built.paths,
    `  </g>`,
  ].join("\n");

  return { svg, scaledWidth, scaledHeight };
}

/**
 * Wide-tracked technical tagline mirroring Crowd OS (`INTELLIGENCE. COORDINATION. IMPACT.`),
 * with subtle #635BFF accent periods.
 */
function renderTaglineText(opts: {
  x: number;
  y: number;
  words: string[];
  fontSize?: number;
  letterSpacing?: number;
  color?: string;
  accentColor?: string;
  anchor?: "start" | "middle";
  stacked?: boolean;
  lineHeight?: number;
}): string {
  const fs = opts.fontSize ?? 13;
  const ls = opts.letterSpacing ?? 3.8;
  const color = opts.color ?? BRAND.muted;
  const accent = opts.accentColor ?? BRAND.accent;
  const anchor = opts.anchor ?? "start";
  const fontFamily = "'Inter', 'SF Pro Display', 'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif";

  if (opts.stacked) {
    const lh = opts.lineHeight ?? fs * 1.75;
    return opts.words
      .map(
        (w, idx) =>
          `<text x="${opts.x}" y="${(opts.y + idx * lh).toFixed(1)}" text-anchor="${anchor}" fill="${color}" font-family="${fontFamily}" font-size="${fs}" font-weight="500" letter-spacing="${ls}">${w}<tspan fill="${accent}">.</tspan></text>`,
      )
      .join("\n  ");
  }

  const spans = opts.words
    .map(
      (w, idx) =>
        `${idx > 0 ? "   " : ""}${w}<tspan fill="${accent}">.</tspan>`,
    )
    .join("");

  return `<text x="${opts.x}" y="${opts.y}" text-anchor="${anchor}" fill="${color}" font-family="${fontFamily}" font-size="${fs}" font-weight="500" letter-spacing="${ls}">${spans}</text>`;
}

// ============================================================================
// 1. assets/logo.svg — Antigravity Plugin App Icon (256x256, obsidian squircle)
// ============================================================================
function buildPluginLogoSvg(): string {
  const svg = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256" role="img" aria-label="Crowd Control Icon">`,
  ].join("\n");
  return `${svg}
  <defs>
    <linearGradient id="obsidianBg" x1="20" y1="20" x2="236" y2="236" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#10101A" />
      <stop offset="55%" stop-color="#050509" />
      <stop offset="100%" stop-color="#000000" />
    </linearGradient>
    <radialGradient id="indigoAura" cx="52%" cy="46%" r="48%">
      <stop offset="0%" stop-color="${BRAND.accent}" stop-opacity="0.22" />
      <stop offset="65%" stop-color="${BRAND.accent}" stop-opacity="0.04" />
      <stop offset="100%" stop-color="${BRAND.accent}" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="rimStroke" x1="20" y1="20" x2="236" y2="236" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${BRAND.accent}" stop-opacity="0.55" />
      <stop offset="45%" stop-color="#2D2D42" stop-opacity="0.85" />
      <stop offset="100%" stop-color="#1C1C2B" stop-opacity="0.9" />
    </linearGradient>
  </defs>

  <!-- Safe ~8% outer margin; obsidian squircle reads crisply on both Light and Dark themes -->
  <rect x="20" y="20" width="216" height="216" rx="48" fill="url(#obsidianBg)" stroke="url(#rimStroke)" stroke-width="2.5" />
  <rect x="22" y="22" width="212" height="212" rx="46" fill="url(#indigoAura)" />

  <!-- Canonical Corvid Sigil -->
  ${renderSigilAt({ cx: 126, cy: 129, height: 152, fill: BRAND.white })}
</svg>
`;
}

// ============================================================================
// 2. assets/logo-circle.svg — Obsidian Circle Icon Variant (256x256)
// ============================================================================
function buildCircleLogoSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256" role="img" aria-label="Crowd Control Circle Icon">
  <defs>
    <radialGradient id="circleBg" cx="45%" cy="35%" r="65%">
      <stop offset="0%" stop-color="#11111B" />
      <stop offset="100%" stop-color="#000000" />
    </radialGradient>
  </defs>
  <circle cx="128" cy="128" r="112" fill="url(#circleBg)" stroke="${BRAND.borderLight}" stroke-width="2.5" />
  ${renderSigilAt({ cx: 126, cy: 129, height: 150, fill: BRAND.white })}
</svg>
`;
}

// ============================================================================
// 3. assets/logo-indigo.svg — Signature Electric Indigo Circle Badge (256x256)
// ============================================================================
function buildIndigoLogoSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256" role="img" aria-label="Crowd Control Indigo Badge">
  <defs>
    <radialGradient id="indigoBadgeGrad" cx="34%" cy="26%" r="76%">
      <stop offset="0%" stop-color="#7B74FF" />
      <stop offset="52%" stop-color="${BRAND.accent}" />
      <stop offset="100%" stop-color="#483EE0" />
    </radialGradient>
  </defs>
  <circle cx="128" cy="128" r="114" fill="url(#indigoBadgeGrad)" />
  ${renderSigilAt({ cx: 126, cy: 129, height: 154, fill: BRAND.white })}
</svg>
`;
}

// ============================================================================
// 4 & 5. assets/wordmark.svg & assets/wordmark-light.svg
// ============================================================================
function buildWordmarkSvg(mode: "dark" | "light"): string {
  const stroke = mode === "dark" ? BRAND.white : BRAND.ink;
  const wm = renderWordmarkGroup({
    text: "Crowd Control",
    accentIndices: [4],
    stroke,
    accentStroke: BRAND.accent,
    x: 24,
    y: 22,
    scale: 1,
  });
  const w = Math.ceil(wm.scaledWidth + 48);
  const h = 112;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Crowd Control Wordmark (${mode})">
  ${wm.svg}
</svg>
`;
}

// ============================================================================
// 6. assets/banner-horizontal.svg — Horizontal Full Logo Hero Banner (1200x320)
//    Directly mirrors Item 4 ("FULL LOGO (HORIZONTAL)") of Crowd OS brand sheet
// ============================================================================
function buildHorizontalBannerSvg(): string {
  const wm = renderWordmarkGroup({
    text: "Crowd Control",
    accentIndices: [4],
    stroke: BRAND.white,
    accentStroke: BRAND.accent,
    x: 384,
    y: 112,
    scale: 0.78,
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 320" width="1200" height="320" role="img" aria-label="Crowd Control - Master. Scout. Fork. Murder.">
  <defs>
    <radialGradient id="bannerGlow" cx="28%" cy="50%" r="36%">
      <stop offset="0%" stop-color="${BRAND.accent}" stop-opacity="0.18" />
      <stop offset="55%" stop-color="${BRAND.accent}" stop-opacity="0.04" />
      <stop offset="100%" stop-color="#000000" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="dividerGrad" x1="0" y1="68" x2="0" y2="252" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${BRAND.accent}" stop-opacity="0" />
      <stop offset="32%" stop-color="#3F3B78" stop-opacity="0.55" />
      <stop offset="50%" stop-color="${BRAND.accentBright}" stop-opacity="1" />
      <stop offset="68%" stop-color="#3F3B78" stop-opacity="0.55" />
      <stop offset="100%" stop-color="${BRAND.accent}" stop-opacity="0" />
    </linearGradient>
    <radialGradient id="dividerSpark" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#9A94FF" stop-opacity="0.72" />
      <stop offset="38%" stop-color="${BRAND.accent}" stop-opacity="0.34" />
      <stop offset="100%" stop-color="${BRAND.accent}" stop-opacity="0" />
    </radialGradient>
  </defs>

  <!-- Obsidian canvas -->
  <rect width="1200" height="320" rx="20" fill="${BRAND.black}" />
  <rect x="1" y="1" width="1198" height="318" rx="19" fill="url(#bannerGlow)" stroke="#1B1B29" stroke-width="1.5" />

  <!-- Corvid Sigil (left) -->
  ${renderSigilAt({ cx: 216, cy: 160, height: 196, fill: BRAND.white })}

  <!-- Signature luminous vertical divider (Crowd OS Item 4 motif) -->
  <ellipse cx="332" cy="160" rx="14" ry="44" fill="url(#dividerSpark)" opacity="0.65" />
  <line x1="332" y1="68" x2="332" y2="252" stroke="url(#dividerGrad)" stroke-width="1.6" />
  <line x1="332" y1="142" x2="332" y2="178" stroke="#D7D5FF" stroke-width="1.6" stroke-linecap="round" opacity="0.85" />

  <!-- Crowded-Sans v1 Wordmark: Crowd Control -->
  ${wm.svg}

  <!-- Wide-tracked technical tagline -->
  ${renderTaglineText({
    x: 386,
    y: 210,
    words: ["MASTER", "SCOUT", "FORK", "MURDER"],
    fontSize: 14.5,
    letterSpacing: 6.4,
    color: "#9AA1B6",
    accentColor: BRAND.accent,
  })}
</svg>
`;
}

// ============================================================================
// 7. assets/logo-stacked.svg — Stacked Vertical Full Logo (512x512)
//    Directly mirrors Item 5 ("FULL LOGO (STACKED)") of Crowd OS brand sheet
// ============================================================================
function buildStackedLogoSvg(): string {
  const wm = renderWordmarkGroup({
    text: "Crowd Control",
    accentIndices: [4],
    stroke: BRAND.white,
    accentStroke: BRAND.accent,
    x: 256,
    y: 316,
    scale: 0.41,
    align: "center",
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="Crowd Control Stacked Logo">
  <defs>
    <radialGradient id="stackedAura" cx="50%" cy="38%" r="45%">
      <stop offset="0%" stop-color="${BRAND.accent}" stop-opacity="0.16" />
      <stop offset="100%" stop-color="#000000" stop-opacity="0" />
    </radialGradient>
  </defs>

  <rect width="512" height="512" rx="28" fill="${BRAND.black}" />
  <rect x="1" y="1" width="510" height="510" rx="27" fill="url(#stackedAura)" stroke="#1B1B29" stroke-width="1.5" />

  <!-- Corvid Sigil (top center) -->
  ${renderSigilAt({ cx: 254, cy: 174, height: 212, fill: BRAND.white })}

  <!-- Crowded-Sans v1 Wordmark -->
  ${wm.svg}

  <!-- Stacked 3-line tagline matching Crowd OS Item 5 -->
  ${renderTaglineText({
    x: 256,
    y: 392,
    words: ["SCOUT", "FORK", "MURDER"],
    fontSize: 13.5,
    letterSpacing: 5.2,
    color: "#9AA1B6",
    accentColor: BRAND.accent,
    anchor: "middle",
    stacked: true,
    lineHeight: 26,
  })}
</svg>
`;
}

// ============================================================================
// 8. assets/social-preview.svg — GitHub Repository Social Preview (1280x640)
// ============================================================================
function buildSocialPreviewSvg(): string {
  const wm = renderWordmarkGroup({
    text: "Crowd Control",
    accentIndices: [4],
    stroke: BRAND.white,
    accentStroke: BRAND.accent,
    x: 422,
    y: 250,
    scale: 0.80,
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 640" width="1280" height="640" role="img" aria-label="Crowd Control - Zero-Copy KV-Cache Orchestration for Antigravity">
  <defs>
    <radialGradient id="ogGlow" cx="30%" cy="48%" r="44%">
      <stop offset="0%" stop-color="${BRAND.accent}" stop-opacity="0.20" />
      <stop offset="55%" stop-color="${BRAND.accent}" stop-opacity="0.04" />
      <stop offset="100%" stop-color="#000000" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="ogDivider" x1="0" y1="186" x2="0" y2="418" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${BRAND.accent}" stop-opacity="0" />
      <stop offset="32%" stop-color="#3F3B78" stop-opacity="0.6" />
      <stop offset="50%" stop-color="${BRAND.accentBright}" stop-opacity="1" />
      <stop offset="68%" stop-color="#3F3B78" stop-opacity="0.6" />
      <stop offset="100%" stop-color="${BRAND.accent}" stop-opacity="0" />
    </linearGradient>
    <radialGradient id="ogSpark" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#9A94FF" stop-opacity="0.72" />
      <stop offset="38%" stop-color="${BRAND.accent}" stop-opacity="0.34" />
      <stop offset="100%" stop-color="${BRAND.accent}" stop-opacity="0" />
    </radialGradient>
  </defs>

  <rect width="1280" height="640" fill="${BRAND.black}" />
  <rect width="1280" height="640" fill="url(#ogGlow)" />

  <!-- Subtle architectural frame -->
  <rect x="36" y="36" width="1208" height="568" rx="20" fill="none" stroke="#191926" stroke-width="1.5" />

  <!-- Top-left org breadcrumb -->
  <text x="76" y="88" fill="#6E758A" font-family="'Inter', 'Segoe UI', sans-serif" font-size="13" font-weight="500" letter-spacing="3.5">CROWDED-SPACE  <tspan fill="${BRAND.accent}">/</tspan>  AGY-CROWD-CONTROL</text>

  <!-- Main horizontal lockup -->
  ${renderSigilAt({ cx: 238, cy: 302, height: 242, fill: BRAND.white })}

  <ellipse cx="368" cy="302" rx="16" ry="52" fill="url(#ogSpark)" opacity="0.65" />
  <line x1="368" y1="186" x2="368" y2="418" stroke="url(#ogDivider)" stroke-width="1.8" />
  <line x1="368" y1="280" x2="368" y2="324" stroke="#D7D5FF" stroke-width="1.8" stroke-linecap="round" opacity="0.85" />

  ${wm.svg}

  ${renderTaglineText({
    x: 424,
    y: 356,
    words: ["MASTER", "SCOUT", "FORK", "MURDER"],
    fontSize: 16,
    letterSpacing: 6.8,
    color: "#9AA1B6",
    accentColor: BRAND.accent,
  })}

  <!-- Footer bar -->
  <line x1="76" y1="534" x2="1204" y2="534" stroke="#1A1A28" stroke-width="1.2" />
  <text x="76" y="572" fill="#8C92A4" font-family="'Inter', 'Segoe UI', sans-serif" font-size="14" font-weight="500" letter-spacing="2.4">ZERO-COPY KV-CACHE ORCHESTRATION FOR ANTIGRAVITY 2.0</text>
  <text x="1204" y="572" text-anchor="end" fill="${BRAND.accentBright}" font-family="'JetBrains Mono', 'Cascadia Code', monospace" font-size="13.5" letter-spacing="1.2">agy acp &#183; session/fork</text>
</svg>
`;
}

// ============================================================================
// 9. assets/brand-sheet.svg — Complete 9-Panel Identity Sheet (1280x860)
//    Directly mirrors the layout of the Crowd OS brand reference image
// ============================================================================
function buildBrandSheetSvg(): string {
  const labelStyle = `fill="#7E8498" font-family="'Inter', 'Segoe UI', sans-serif" font-size="11.5" font-weight="500" letter-spacing="2.2"`;

  // Panel 2: "Crowd"
  const p2 = renderWordmarkGroup({
    text: "Crowd",
    accentIndices: [4],
    x: 382,
    y: 158,
    scale: 0.46,
    align: "center",
  });

  // Panel 3: "Control"
  const p3 = renderWordmarkGroup({
    text: "Control",
    x: 636,
    y: 160,
    scale: 0.39,
    align: "center",
  });

  // Panel 4: Horizontal Full Logo
  const p4 = renderWordmarkGroup({
    text: "Crowd Control",
    accentIndices: [4],
    x: 924,
    y: 154,
    scale: 0.33,
  });

  // Panel 5: Stacked Full Logo
  const p5 = renderWordmarkGroup({
    text: "Crowd Control",
    accentIndices: [4],
    x: 192,
    y: 520,
    scale: 0.24,
    align: "center",
  });

  // Panel 8: Wordmark Only Variants
  const v1 = renderWordmarkGroup({ text: "Crowd", accentIndices: [4], x: 58, y: 742, scale: 0.34 });
  const v2 = renderWordmarkGroup({ text: "Crowd Control", accentIndices: [4], x: 242, y: 742, scale: 0.31 });
  const v3 = renderWordmarkGroup({ text: "CROWD CONTROL", accentIndices: [4], x: 582, y: 742, scale: 0.24 });
  const v4 = renderWordmarkGroup({ text: "crowd control", accentIndices: [4], x: 58, y: 800, scale: 0.28 });

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 860" width="1280" height="860" role="img" aria-label="Crowd Control Brand Identity Sheet">
  <defs>
    <linearGradient id="sheetDividerGlow" x1="0" y1="126" x2="0" y2="232" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${BRAND.accent}" stop-opacity="0" />
      <stop offset="50%" stop-color="${BRAND.accentBright}" stop-opacity="0.95" />
      <stop offset="100%" stop-color="${BRAND.accent}" stop-opacity="0" />
    </linearGradient>
    <radialGradient id="sheetIndigoGrad" cx="35%" cy="28%" r="74%">
      <stop offset="0%" stop-color="#7B74FF" />
      <stop offset="52%" stop-color="${BRAND.accent}" />
      <stop offset="100%" stop-color="#483EE0" />
    </radialGradient>
    <linearGradient id="sheetSquircleBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#11111C" />
      <stop offset="100%" stop-color="#000000" />
    </linearGradient>
  </defs>

  <rect width="1280" height="860" fill="${BRAND.black}" />

  <!-- ======================= ROW 1 (1..4) ======================= -->
  <text x="58" y="54" ${labelStyle}>1. SIGIL (CORVID)</text>
  ${renderSigilAt({ cx: 158, cy: 184, height: 176, fill: BRAND.white })}

  <text x="298" y="54" ${labelStyle}>2. WORDMARK</text>
  ${p2.svg}

  <text x="546" y="54" ${labelStyle}>3. SUB-MARK</text>
  ${p3.svg}

  <text x="796" y="54" ${labelStyle}>4. FULL LOGO (HORIZONTAL)</text>
  ${renderSigilAt({ cx: 846, cy: 178, height: 112, fill: BRAND.white })}
  <line x1="904" y1="126" x2="904" y2="232" stroke="url(#sheetDividerGlow)" stroke-width="1.5" />
  <line x1="904" y1="168" x2="904" y2="188" stroke="#D7D5FF" stroke-width="1.5" stroke-linecap="round" opacity="0.85" />
  ${p4.svg}
  ${renderTaglineText({
    x: 925,
    y: 198,
    words: ["MASTER", "SCOUT", "FORK", "MURDER"],
    fontSize: 9,
    letterSpacing: 3.0,
    color: "#8E94A8",
    accentColor: BRAND.accent,
  })}

  <!-- Horizontal divider 1 -->
  <line x1="48" y1="312" x2="1232" y2="312" stroke="#1E1E2C" stroke-width="1.2" />

  <!-- ======================= ROW 2 (5..7) ======================= -->
  <text x="58" y="352" ${labelStyle}>5. FULL LOGO (STACKED)</text>
  ${renderSigilAt({ cx: 192, cy: 444, height: 120, fill: BRAND.white })}
  ${p5.svg}
  ${renderTaglineText({
    x: 192,
    y: 560,
    words: ["SCOUT", "FORK", "MURDER"],
    fontSize: 10,
    letterSpacing: 3.4,
    color: "#8E94A8",
    accentColor: BRAND.accent,
    anchor: "middle",
    stacked: true,
    lineHeight: 19,
  })}

  <text x="378" y="352" ${labelStyle}>6. LOGO MARK (ICON)</text>
  <rect x="378" y="392" width="184" height="184" rx="40" fill="url(#sheetSquircleBg)" stroke="${BRAND.borderLight}" stroke-width="1.8" />
  ${renderSigilAt({ cx: 468, cy: 485, height: 132, fill: BRAND.white })}

  <!-- Vertical divider between 6 and 7 -->
  <line x1="612" y1="342" x2="612" y2="610" stroke="#1E1E2C" stroke-width="1.2" />

  <text x="652" y="352" ${labelStyle}>7. ICON VARIANTS</text>

  <!-- Variant 7a: Obsidian Squircle -->
  <rect x="656" y="424" width="118" height="118" rx="26" fill="url(#sheetSquircleBg)" stroke="${BRAND.borderLight}" stroke-width="1.5" />
  ${renderSigilAt({ cx: 714, cy: 484, height: 82, fill: BRAND.white })}

  <!-- Variant 7b: Obsidian Circle -->
  <circle cx="858" cy="483" r="59" fill="url(#sheetSquircleBg)" stroke="${BRAND.borderLight}" stroke-width="1.5" />
  ${renderSigilAt({ cx: 857, cy: 484, height: 80, fill: BRAND.white })}

  <!-- Variant 7c: Raw Monochrome Sigil -->
  ${renderSigilAt({ cx: 1002, cy: 484, height: 88, fill: BRAND.white })}

  <!-- Variant 7d: Signature Electric Indigo Circle -->
  <circle cx="1152" cy="483" r="61" fill="url(#sheetIndigoGrad)" />
  ${renderSigilAt({ cx: 1151, cy: 484, height: 84, fill: BRAND.white })}

  <!-- Horizontal divider 2 -->
  <line x1="48" y1="646" x2="1232" y2="646" stroke="#1E1E2C" stroke-width="1.2" />

  <!-- ======================= ROW 3 (8..9) ======================= -->
  <text x="58" y="688" ${labelStyle}>8. WORDMARK ONLY (VARIANTS &#8212; CROWDED-SANS V1)</text>
  ${v1.svg}
  ${v2.svg}
  ${v3.svg}
  ${v4.svg}

  <!-- Brand palette swatches beside lowercase variant -->
  <g transform="translate(420, 796)">
    <rect x="0" y="0" width="24" height="24" rx="6" fill="#000000" stroke="#2D2D42" stroke-width="1.2" />
    <text x="34" y="16" fill="#7E8498" font-family="'JetBrains Mono', monospace" font-size="11">#000000</text>
    <rect x="116" y="0" width="24" height="24" rx="6" fill="#FFFFFF" />
    <text x="150" y="16" fill="#7E8498" font-family="'JetBrains Mono', monospace" font-size="11">#FFFFFF</text>
    <rect x="232" y="0" width="24" height="24" rx="6" fill="#635BFF" />
    <text x="266" y="16" fill="#9A94FF" font-family="'JetBrains Mono', monospace" font-size="11">#635BFF</text>
  </g>

  <line x1="876" y1="668" x2="876" y2="836" stroke="#1E1E2C" stroke-width="1.2" />

  <text x="904" y="688" ${labelStyle}>9. FAVICON (MULTI-SIZE)</text>

  <!-- 1024px preview -->
  <rect x="904" y="718" width="90" height="90" rx="20" fill="url(#sheetSquircleBg)" stroke="${BRAND.borderLight}" stroke-width="1.4" />
  ${renderSigilAt({ cx: 948, cy: 764, height: 64, fill: BRAND.white })}
  <text x="949" y="832" text-anchor="middle" fill="#6E758A" font-family="'Inter', sans-serif" font-size="11">1024px</text>

  <!-- 512px preview -->
  <rect x="1020" y="742" width="66" height="66" rx="15" fill="url(#sheetSquircleBg)" stroke="${BRAND.borderLight}" stroke-width="1.2" />
  ${renderSigilAt({ cx: 1052, cy: 776, height: 46, fill: BRAND.white })}
  <text x="1053" y="832" text-anchor="middle" fill="#6E758A" font-family="'Inter', sans-serif" font-size="11">512px</text>

  <!-- 128px preview -->
  <rect x="1112" y="764" width="44" height="44" rx="10" fill="url(#sheetSquircleBg)" stroke="${BRAND.borderLight}" stroke-width="1.1" />
  ${renderSigilAt({ cx: 1133, cy: 786, height: 30, fill: BRAND.white })}
  <text x="1134" y="832" text-anchor="middle" fill="#6E758A" font-family="'Inter', sans-serif" font-size="11">128px</text>

  <!-- 32px preview -->
  <rect x="1184" y="782" width="26" height="26" rx="6" fill="url(#sheetSquircleBg)" stroke="${BRAND.borderLight}" stroke-width="1" />
  ${renderSigilAt({ cx: 1196.5, cy: 795, height: 17, fill: BRAND.white })}
  <text x="1197" y="832" text-anchor="middle" fill="#6E758A" font-family="'Inter', sans-serif" font-size="11">32px</text>
</svg>
`;
}

const outputs: Array<{ filename: string; content: string }> = [
  { filename: "logo.svg", content: buildPluginLogoSvg() },
  { filename: "logo-circle.svg", content: buildCircleLogoSvg() },
  { filename: "logo-indigo.svg", content: buildIndigoLogoSvg() },
  { filename: "wordmark.svg", content: buildWordmarkSvg("dark") },
  { filename: "wordmark-light.svg", content: buildWordmarkSvg("light") },
  { filename: "banner-horizontal.svg", content: buildHorizontalBannerSvg() },
  { filename: "logo-stacked.svg", content: buildStackedLogoSvg() },
  { filename: "social-preview.svg", content: buildSocialPreviewSvg() },
  { filename: "brand-sheet.svg", content: buildBrandSheetSvg() },
];

for (const out of outputs) {
  const dest = path.join(ASSETS_DIR, out.filename);
  writeFileSync(dest, out.content, "utf8");
  console.log(`Generated assets/${out.filename} (${(Buffer.byteLength(out.content, "utf8") / 1024).toFixed(1)} KB)`);
}
