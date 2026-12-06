import { normalizePlatform } from "./config.mjs";

const normalizeThemeMode = (raw) => {
	const clean = String(raw || "").trim().toLowerCase();
	return clean === "light" || clean === "dark" ? clean : "auto";
};

const FONT_RULE = `    .font {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif;
      -webkit-font-smoothing: antialiased;
    }`;

// Canonical M3E 1.5.0 (Nov 2026) MotionScheme.expressive() spring linear() curves & cubic-bezier fallbacks
// Synced with https://kohl.gg/theme/tokens.json
const SP_FAST_LIN =
	"linear(0, 0.147 6.2%, 0.44 12.5%, 0.726 18.8%, 0.934 25%, 1.05 31.2%, 1.092 37.5%, 1.088 43.8%, 1.063 50%, 1.035 56.2%, 1.012 62.5%, 0.998 68.8%, 0.992 75%, 0.991 81.2%, 0.993 87.5%, 0.996 93.8%, 1)";
const SP_DEF_LIN =
	"linear(0, 0.134 6.2%, 0.383 12.5%, 0.619 18.8%, 0.796 25%, 0.909 31.2%, 0.973 37.5%, 1.003 43.8%, 1.014 50%, 1.015 56.2%, 1.012 62.5%, 1.008 68.8%, 1.005 75%, 1.002 81.2%, 1.001 87.5%, 1 93.8%, 1)";
const EF_FAST_LIN =
	"linear(0, 0.181 8.3%, 0.456 16.7%, 0.672 25%, 0.813 33.3%, 0.897 41.7%, 0.945 50%, 0.971 58.3%, 0.985 66.7%, 0.992 75%, 0.996 83.3%, 0.998 91.7%, 1)";
const EF_DEF_LIN =
	"linear(0, 0.144 8.3%, 0.385 16.7%, 0.594 25%, 0.745 33.3%, 0.845 41.7%, 0.908 50%, 0.947 58.3%, 0.969 66.7%, 0.983 75%, 0.99 83.3%, 0.995 91.7%, 1)";
const SP_FAST = "cubic-bezier(0.42, 1.67, 0.21, 0.90)";
const SP_DEF = "cubic-bezier(0.38, 1.21, 0.22, 1.00)";
const EF_FAST = "cubic-bezier(0.31, 0.94, 0.34, 1.00)";
const EF_DEF = "cubic-bezier(0.34, 0.80, 0.34, 1.00)";
const AMBIENT_SINE = "cubic-bezier(0.45, 0.05, 0.55, 0.95)";

const SURFACE = Object.freeze({
	light: { card: "#ebeff7", title: "#0c0e14", sub: "#4a5266", tierPillBg: "#e3e7f1", tierPillText: "#4a5266" },
	dark: { card: "#111319", title: "#e9eaee", sub: "#969ba6", tierPillBg: "#171a22", tierPillText: "#969ba6" },
});

const mkTone = (mode, [card, sub, watermark, slot, icon, pill, pillText]) => ({
	...SURFACE[mode], card, sub, watermark, slot, icon, pill, pillText,
});
const mkPlatform = (light, dark) => ({
	light: mkTone("light", light),
	dark: mkTone("dark", dark),
});

const PLATFORM_PALETTES = Object.freeze({
	github: mkPlatform(
		["#f8e5ea", "#69546d", "#db2777", "#f7c7d4", "#be185d", "#c02678", "#ffffff"],
		["#261c23", "#ab9fbd", "#f472b6", "#4a2c3d", "#f472b6", "#f472b6", "#2e091e"],
	),
	kofi: mkPlatform(
		["#f7e7e4", "#685764", "#dc4a2e", "#f6cdc4", "#c2361c", "#c2361c", "#ffffff"],
		["#271d1e", "#ada1b1", "#ff8066", "#4d302c", "#ff8066", "#ff8066", "#300c0a"],
	),
	opencollective: mkPlatform(
		["#e1e9f9", "#475982", "#2563eb", "#bfd3f9", "#1d4ed8", "#1d4ed8", "#ffffff"],
		["#1b1f29", "#92a5c8", "#60a5fa", "#29374e", "#60a5fa", "#60a5fa", "#0f172a"],
	),
	polar: mkPlatform(
		["#e3e7f8", "#4b5581", "#4f46e5", "#c4ccf8", "#4338ca", "#4338ca", "#ffffff"],
		["#1c1e29", "#96a2c8", "#818cf8", "#2e324d", "#818cf8", "#818cf8", "#13112b"],
	),
	patreon: mkPlatform(
		["#f7e7e3", "#685762", "#d9480f", "#f5ccc1", "#c2410c", "#c2410c", "#ffffff"],
		["#261e1c", "#aba4ae", "#fb923c", "#4b3326", "#fb923c", "#fb923c", "#290d04"],
	),
});

const safePlatform = (raw) => {
	const p = normalizePlatform(raw);
	return Object.hasOwn(PLATFORM_PALETTES, p) ? p : "github";
};

function wrapThemeCss(baseCss, lightCss, darkCss, mode) {
	const m = normalizeThemeMode(mode);
	const blocks = m === "light" ? [baseCss, lightCss] : m === "dark" ? [baseCss, darkCss]
		: [baseCss, lightCss, `  @media (prefers-color-scheme: dark) {\n${darkCss}\n  }`];
	return `  <style>\n${blocks.filter(Boolean).join("\n")}\n  </style>`;
}

const WALL_INTERACTION_CSS = `  a { cursor: pointer; text-decoration: none; outline: none; }
  a:is(:hover,:focus-visible) :is(.sponsor-name,.sponsor-login) { text-decoration: underline; }`;

const WALL_MOTION_CSS = `  :root { --sp: ${SP_FAST}; --ef: ${EF_FAST}; }
  @supports (animation-timing-function: linear(0, 1)) { :root { --sp: ${SP_FAST_LIN}; --ef: ${EF_FAST_LIN}; } }
  .tile { animation: m3e-fade 200ms ${EF_DEF} both; animation-timing-function: ${EF_DEF_LIN}; }
  .avatar-in { animation: m3e-avatar-pop 350ms var(--sp) var(--d,0ms) backwards, m3e-fade 150ms var(--ef) var(--d,0ms) backwards; transition: transform 350ms var(--sp); }
  .sponsor-name,.sponsor-login { transition: fill 150ms var(--ef); }
  a:is(:hover,:focus-visible) .avatar-in { transform: scale(1.06); }
  a:active .avatar-in { transform: scale(0.95); }
  .f-cw { animation: m3e-spin-cw 52s linear infinite; }
  .f-ccw { animation: m3e-spin-ccw 56s linear infinite; }
  @keyframes m3e-fade { from { opacity: 0; } to { opacity: 1; } }
  @keyframes m3e-avatar-pop { from { transform: scale(0.82); } to { transform: none; } }
  @keyframes m3e-spin-cw { to { transform: rotate(360deg); } }
  @keyframes m3e-spin-ccw { to { transform: rotate(-360deg); } }
  @media (prefers-reduced-motion: reduce) { .tile,.avatar-in,.sponsor-name,.sponsor-login,.f-cw,.f-ccw { animation: none; opacity: 1; transform: none; transition: none; } a:is(:hover,:focus-visible,:active) .avatar-in { transform: none; } }`;

const cardAnim = (sel, kf, fast, offset) => {
	const d = offset ? `calc(var(--d, 0ms) + ${offset}ms)` : "var(--d, 0ms)";
	const [ms, sp, spL, fMs, ef, efL] = fast
		? [350, SP_FAST, SP_FAST_LIN, 150, EF_FAST, EF_FAST_LIN]
		: [500, SP_DEF, SP_DEF_LIN, 200, EF_DEF, EF_DEF_LIN];
	return `    .${sel} {\n      animation: ${kf} ${ms}ms ${sp} ${d} both, m3e-fade ${fMs}ms ${ef} ${d} both;\n      animation-timing-function: ${spL}, ${efL};\n    }`;
};

const CARD_MOTION_CSS = [
	cardAnim("tile", "m3e-card-scale", false, 0),
	cardAnim("medallion-in", "m3e-pop", true, 45),
	cardAnim("copy-in", "m3e-rise", false, 70),
	cardAnim("pill-in", "m3e-pill-pop", true, 100),
	`    .wm-spin-cw { animation: m3e-spin-cw 56s linear infinite; }
    .wm-spin-ccw { animation: m3e-spin-ccw 60s linear infinite; }
    .frame-spin-cw { animation: m3e-spin-cw 48s linear infinite; }
    .frame-spin-ccw { animation: m3e-spin-ccw 52s linear infinite; }
    .frame-breathe { animation: m3e-frame-breathe 10s ${AMBIENT_SINE} infinite alternate; }
    .icon-pulse-github { animation: m3e-heart 5.2s ${AMBIENT_SINE} 550ms infinite; }
    .icon-float-kofi { animation: m3e-float 5.6s ${AMBIENT_SINE} 550ms infinite alternate; }
    .icon-breathe { animation: m3e-breathe 5.6s ${AMBIENT_SINE} 550ms infinite alternate; }
    @keyframes m3e-fade { from { opacity: 0; } to { opacity: 1; } }
    @keyframes m3e-card-scale { from { transform: scale(0.95); } to { transform: none; } }
    @keyframes m3e-pop { from { transform: scale(0.76) rotate(-10deg); } to { transform: none; } }
    @keyframes m3e-rise { from { transform: translateY(8px); } to { transform: none; } }
    @keyframes m3e-pill-pop { from { transform: scale(0.88); } to { transform: none; } }
    @keyframes m3e-spin-cw { to { transform: rotate(360deg); } }
    @keyframes m3e-spin-ccw { to { transform: rotate(-360deg); } }
    @keyframes m3e-frame-breathe { from { transform: scale(0.97) rotate(-2deg); } to { transform: scale(1.04) rotate(2deg); } }
    @keyframes m3e-heart { 0%, 68%, 100% { transform: scale(1); } 75% { transform: scale(1.09); animation-timing-function: ${SP_FAST}; } 82% { transform: scale(1); } 89% { transform: scale(1.055); animation-timing-function: ${SP_FAST}; } }
    @keyframes m3e-float { from { transform: translateY(0.7px); } to { transform: translateY(-1.1px); } }
    @keyframes m3e-breathe { from { transform: scale(0.97); } to { transform: scale(1.04); } }
    @media (prefers-reduced-motion: reduce) {
      .tile, .medallion-in, .copy-in, .pill-in, .wm-spin-cw, .wm-spin-ccw, .frame-spin-cw, .frame-spin-ccw, .frame-breathe, .icon-pulse-github, .icon-float-kofi, .icon-breathe { animation: none; opacity: 1; transform: none; }
    }`,
].join("\n");

const WALL_TYPOGRAPHY = `    .tier-heading { font-size: 12px; font-weight: 600; letter-spacing: 0.015em; }
    .sponsor-name { font-size: 12px; font-weight: 600; letter-spacing: -0.01em; text-anchor: middle; }
    .sponsor-login { font-size: 11px; font-weight: 500; text-anchor: middle; }
    .avatar-initial, .avatar-initial-featured { font-weight: 700; text-anchor: middle; }`;

function buildWallColorCss(isDark) {
	const s = isDark ? SURFACE.dark : SURFACE.light;
	const featBg = isDark ? "#2c1726" : "#fce2f0";
	const featFg = isDark ? "#f472b6" : "#be185d";
	return `  .tier-pill { fill: ${s.tierPillBg}; }
  .tier-heading { fill: ${s.tierPillText}; }
  .sponsor-name,.avatar-initial,a:is(:hover,:focus-visible) .sponsor-login { fill: ${s.title}; }
  .sponsor-login { fill: ${s.sub}; }
  .avatar-fallback { fill: ${s.card}; }
  .avatar-ring-featured,.avatar-fallback-featured,.f-cw,.f-ccw { fill: ${featBg}; }
  .avatar-initial-featured { fill: ${featFg}; }
  a:focus-visible { outline: 3px solid ${featFg}; outline-offset: 2px; }`;
}

/** Emits scoped M3E CSS for sponsors wall SVGs (`mode`: `"auto" | "light" | "dark"`). */
export function renderWallStyle(mode = "auto") {
	const m = normalizeThemeMode(mode);
	const baseCss = [
		`  :root { color-scheme: ${m === "auto" ? "light dark" : m}; }`,
		FONT_RULE, WALL_INTERACTION_CSS, WALL_MOTION_CSS, WALL_TYPOGRAPHY,
	].join("\n");
	return wrapThemeCss(baseCss, buildWallColorCss(false), buildWallColorCss(true), m);
}

function buildCardColors(p, isDark) {
	const c = isDark ? PLATFORM_PALETTES[p].dark : PLATFORM_PALETTES[p].light;
	return `    .cta-card-${p} { fill: ${c.card}; }
    .cta-wash-peak-${p} { stop-color: ${c.watermark}; stop-opacity: ${isDark ? "0.15" : "0.12"}; }
    .cta-wash-mid-${p} { stop-color: ${c.watermark}; stop-opacity: ${isDark ? "0.055" : "0.045"}; }
    .cta-wash-end-${p} { stop-color: ${c.watermark}; stop-opacity: 0; }
    .cta-title, .cta-title-${p} { fill: ${c.title}; }
    .cta-sub, .cta-sub-${p} { fill: ${c.sub}; }
    .cta-watermark-${p} { fill: ${c.watermark}; fill-opacity: ${isDark ? "0.1" : "0.09"}; }
    .cta-slot-${p} { fill: ${c.slot}; }
    .cta-icon-${p} { fill: ${c.icon}; }
    .cta-pill-${p} { fill: ${c.pill}; }
    .cta-pill-text-${p} { fill: ${c.pillText}; }`;
}

const buildCardTypography = (p) => `    .cta-title { font-size: 16px; font-weight: 600; letter-spacing: -0.015em; }
    .cta-sub { font-size: 12px; font-weight: 400; }
    .cta-pill-text-${p} { font-size: 12px; font-weight: 600; letter-spacing: -0.01em; }`;

/** Emits scoped M3E CSS for a single platform CTA card SVG (`mode`: `"auto" | "light" | "dark"`). */
export function renderCardStyle(platform = "github", mode = "auto") {
	const p = safePlatform(platform);
	const baseCss = [FONT_RULE, CARD_MOTION_CSS, buildCardTypography(p)].join("\n");
	return wrapThemeCss(baseCss, buildCardColors(p, false), buildCardColors(p, true), mode);
}
