import {
	DEFAULT_THEME,
	normalizePlatform,
	normalizeTheme,
	SVG_THEMES,
} from "./config.mjs";

const SVG_THEME_MODES = Object.freeze({
	AUTO: "auto",
	LIGHT: "light",
	DARK: "dark",
});

function normalizeThemeMode(raw) {
	const clean = String(raw || "")
		.trim()
		.toLowerCase();
	if (clean === SVG_THEME_MODES.LIGHT) return SVG_THEME_MODES.LIGHT;
	if (clean === SVG_THEME_MODES.DARK) return SVG_THEME_MODES.DARK;
	return SVG_THEME_MODES.AUTO;
}

const FONT_RULE = [
	"    .font {",
	"      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif;",
	"      -webkit-font-smoothing: antialiased;",
	"    }",
].join("\n");

// Canonical M3E 1.5.0 (Nov 2026) MotionScheme.expressive() spring linear() curves (synced with kohltastrophe & kohl.gg)
const M3E_FAST_SPATIAL_LINEAR =
	"linear(0, 0.147 6.2%, 0.44 12.5%, 0.726 18.8%, 0.934 25%, 1.05 31.2%, 1.092 37.5%, 1.088 43.8%, 1.063 50%, 1.035 56.2%, 1.012 62.5%, 0.998 68.8%, 0.992 75%, 0.991 81.2%, 0.993 87.5%, 0.996 93.8%, 1)";
const M3E_DEFAULT_SPATIAL_LINEAR =
	"linear(0, 0.134 6.2%, 0.383 12.5%, 0.619 18.8%, 0.796 25%, 0.909 31.2%, 0.973 37.5%, 1.003 43.8%, 1.014 50%, 1.015 56.2%, 1.012 62.5%, 1.008 68.8%, 1.005 75%, 1.002 81.2%, 1.001 87.5%, 1 93.8%, 1)";
const M3E_FAST_EFFECTS_LINEAR =
	"linear(0, 0.181 8.3%, 0.456 16.7%, 0.672 25%, 0.813 33.3%, 0.897 41.7%, 0.945 50%, 0.971 58.3%, 0.985 66.7%, 0.992 75%, 0.996 83.3%, 0.998 91.7%, 1)";
const M3E_DEFAULT_EFFECTS_LINEAR =
	"linear(0, 0.167 8.3%, 0.431 16.7%, 0.645 25%, 0.791 33.3%, 0.881 41.7%, 0.934 50%, 0.964 58.3%, 0.981 66.7%, 0.99 75%, 0.995 83.3%, 0.997 91.7%, 1)";

// Shared borderless M3E neutral surfaceContainer tokens — synchronized 1:1 with kohltastrophe profile palette
const EXPRESSIVE_SURFACE = Object.freeze({
	light: Object.freeze({
		card: "#eff2f9",
		title: "#11141c",
		sub: "#4c556b",
		tierPillBg: "#e2e7f3",
		tierPillText: "#343c50",
	}),
	dark: Object.freeze({
		card: "#161b26",
		title: "#f2f5fc",
		sub: "#9aa5be",
		tierPillBg: "#212838",
		tierPillText: "#c5cde0",
	}),
});

function expressiveCardPalette(mode, overrides) {
	const s = EXPRESSIVE_SURFACE[mode];
	return Object.freeze({
		card: s.card,
		title: s.title,
		sub: s.sub,
		...overrides,
	});
}

// Borderless M3E colored tonal card surfaces + tonal medallions + WCAG AA (>= 4.5:1) CTA pills & Classic tokens
const PLATFORM_PALETTES = Object.freeze({
	github: Object.freeze({
		expressive: Object.freeze({
			light: expressiveCardPalette("light", {
				card: "#f8e5ea",
				sub: "#69546d",
				watermark: "#db2777",
				slot: "#f7c7d4",
				icon: "#be185d",
				pill: "#c02678",
				pillText: "#ffffff",
			}),
			dark: expressiveCardPalette("dark", {
				card: "#261c23",
				sub: "#ab9fbd",
				watermark: "#f472b6",
				slot: "#4a2c3d",
				icon: "#f472b6",
				pill: "#f472b6",
				pillText: "#2e091e",
			}),
		}),
		classic: Object.freeze({
			light: Object.freeze({ accent: "#bf3989", pillText: "#9e246f" }),
			dark: Object.freeze({ accent: "#db61a2", pillText: "#f285c0" }),
		}),
	}),
	kofi: Object.freeze({
		expressive: Object.freeze({
			light: expressiveCardPalette("light", {
				card: "#f7e7e4",
				sub: "#685764",
				watermark: "#dc4a2e",
				slot: "#f6cdc4",
				icon: "#c2361c",
				pill: "#c2361c",
				pillText: "#ffffff",
			}),
			dark: expressiveCardPalette("dark", {
				card: "#271d1e",
				sub: "#ada1b1",
				watermark: "#ff8066",
				slot: "#4d302c",
				icon: "#ff8066",
				pill: "#ff8066",
				pillText: "#300c0a",
			}),
		}),
		classic: Object.freeze({
			light: Object.freeze({ accent: "#c9382b", pillText: "#b0261e" }),
			dark: Object.freeze({ accent: "#ff7875", pillText: "#ff9491" }),
		}),
	}),
	opencollective: Object.freeze({
		expressive: Object.freeze({
			light: expressiveCardPalette("light", {
				card: "#e1e9f9",
				sub: "#475982",
				watermark: "#2563eb",
				slot: "#bfd3f9",
				icon: "#1d4ed8",
				pill: "#1d4ed8",
				pillText: "#ffffff",
			}),
			dark: expressiveCardPalette("dark", {
				card: "#1b1f29",
				sub: "#92a5c8",
				watermark: "#60a5fa",
				slot: "#29374e",
				icon: "#60a5fa",
				pill: "#60a5fa",
				pillText: "#0f172a",
			}),
		}),
		classic: Object.freeze({
			light: Object.freeze({ accent: "#0969da", pillText: "#0550ae" }),
			dark: Object.freeze({ accent: "#58a6ff", pillText: "#79c0ff" }),
		}),
	}),
	polar: Object.freeze({
		expressive: Object.freeze({
			light: expressiveCardPalette("light", {
				card: "#e3e7f8",
				sub: "#4b5581",
				watermark: "#4f46e5",
				slot: "#c4ccf8",
				icon: "#4338ca",
				pill: "#4338ca",
				pillText: "#ffffff",
			}),
			dark: expressiveCardPalette("dark", {
				card: "#1c1e29",
				sub: "#96a2c8",
				watermark: "#818cf8",
				slot: "#2e324d",
				icon: "#818cf8",
				pill: "#818cf8",
				pillText: "#13112b",
			}),
		}),
		classic: Object.freeze({
			light: Object.freeze({ accent: "#0052cc", pillText: "#0047b3" }),
			dark: Object.freeze({ accent: "#58a6ff", pillText: "#79c0ff" }),
		}),
	}),
	patreon: Object.freeze({
		expressive: Object.freeze({
			light: expressiveCardPalette("light", {
				card: "#f7e7e3",
				sub: "#685762",
				watermark: "#d9480f",
				slot: "#f5ccc1",
				icon: "#c2410c",
				pill: "#c2410c",
				pillText: "#ffffff",
			}),
			dark: expressiveCardPalette("dark", {
				card: "#261e1c",
				sub: "#aba4ae",
				watermark: "#fb923c",
				slot: "#4b3326",
				icon: "#fb923c",
				pill: "#fb923c",
				pillText: "#290d04",
			}),
		}),
		classic: Object.freeze({
			light: Object.freeze({ accent: "#c2410c", pillText: "#a63007" }),
			dark: Object.freeze({ accent: "#ff8066", pillText: "#ff9b85" }),
		}),
	}),
});

function wrapThemeCss(baseCss, lightCss, darkCss, mode) {
	const resolvedMode = normalizeThemeMode(mode);
	const blocks = [baseCss];
	if (resolvedMode === SVG_THEME_MODES.LIGHT) {
		blocks.push(lightCss);
	} else if (resolvedMode === SVG_THEME_MODES.DARK) {
		blocks.push(darkCss);
	} else {
		blocks.push(lightCss);
		blocks.push(
			`    @media (prefers-color-scheme: dark) {\n${darkCss
				.split("\n")
				.map((line) => (line ? `  ${line}` : line))
				.join("\n")}\n    }`,
		);
	}
	return `  <style>\n${blocks.filter(Boolean).join("\n")}\n  </style>`;
}

const WALL_MOTION_CSS = [
	"    .tile {",
	"      animation: m3e-fade 200ms cubic-bezier(0.34, 0.80, 0.34, 1.00) both;",
	`      animation-timing-function: ${M3E_DEFAULT_EFFECTS_LINEAR};`,
	"    }",
	"    .avatar-in {",
	"      animation: m3e-avatar-pop 350ms cubic-bezier(0.42, 1.67, 0.21, 0.90) var(--d, 0ms) both, m3e-fade 150ms cubic-bezier(0.31, 0.94, 0.34, 1.00) var(--d, 0ms) both;",
	`      animation-timing-function: ${M3E_FAST_SPATIAL_LINEAR}, ${M3E_FAST_EFFECTS_LINEAR};`,
	"    }",
	"    .f-cw { animation: m3e-spin-cw 50s linear infinite; }",
	"    .f-ccw { animation: m3e-spin-ccw 54s linear infinite; }",
	"    @keyframes m3e-fade { from { opacity: 0; } to { opacity: 1; } }",
	"    @keyframes m3e-avatar-pop { from { transform: scale(0.84); } to { transform: none; } }",
	"    @keyframes m3e-spin-cw { to { transform: rotate(360deg); } }",
	"    @keyframes m3e-spin-ccw { to { transform: rotate(-360deg); } }",
	"    @media (prefers-reduced-motion: reduce) {",
	"      .tile, .avatar-in, .f-cw, .f-ccw { animation: none; opacity: 1; transform: none; }",
	"    }",
].join("\n");

const CARD_MOTION_CSS = [
	"    .tile {",
	"      animation: m3e-fade 200ms cubic-bezier(0.34, 0.80, 0.34, 1.00) var(--d, 0ms) both;",
	`      animation-timing-function: ${M3E_DEFAULT_EFFECTS_LINEAR};`,
	"    }",
	"    .medallion-in {",
	"      animation: m3e-pop 350ms cubic-bezier(0.42, 1.67, 0.21, 0.90) calc(var(--d, 0ms) + 40ms) both, m3e-fade 150ms cubic-bezier(0.31, 0.94, 0.34, 1.00) calc(var(--d, 0ms) + 40ms) both;",
	`      animation-timing-function: ${M3E_FAST_SPATIAL_LINEAR}, ${M3E_FAST_EFFECTS_LINEAR};`,
	"    }",
	"    .copy-in {",
	"      animation: m3e-rise 500ms cubic-bezier(0.27, 1.06, 0.18, 1.00) calc(var(--d, 0ms) + 65ms) both, m3e-fade 200ms cubic-bezier(0.34, 0.80, 0.34, 1.00) calc(var(--d, 0ms) + 65ms) both;",
	`      animation-timing-function: ${M3E_DEFAULT_SPATIAL_LINEAR}, ${M3E_DEFAULT_EFFECTS_LINEAR};`,
	"    }",
	"    .wm-spin-cw { animation: m3e-spin-cw 54s linear infinite; }",
	"    .wm-spin-ccw { animation: m3e-spin-ccw 58s linear infinite; }",
	"    .frame-spin-cw { animation: m3e-spin-cw 46s linear infinite; }",
	"    .frame-spin-ccw { animation: m3e-spin-ccw 48s linear infinite; }",
	"    .frame-breathe { animation: m3e-frame-breathe 7.5s ease-in-out infinite alternate; }",
	"    .icon-pulse-github { animation: m3e-heart 4.8s ease-in-out 500ms infinite; }",
	"    .icon-float-kofi { animation: m3e-float 5.2s ease-in-out 500ms infinite alternate; }",
	"    .icon-breathe { animation: m3e-breathe 5s ease-in-out 500ms infinite alternate; }",
	"    @keyframes m3e-fade { from { opacity: 0; } to { opacity: 1; } }",
	"    @keyframes m3e-pop { from { transform: scale(0.72) rotate(-10deg); } to { transform: none; } }",
	"    @keyframes m3e-rise { from { transform: translateY(4px); } to { transform: none; } }",
	"    @keyframes m3e-spin-cw { to { transform: rotate(360deg); } }",
	"    @keyframes m3e-spin-ccw { to { transform: rotate(-360deg); } }",
	"    @keyframes m3e-frame-breathe { from { transform: scale(0.97) rotate(-2deg); } to { transform: scale(1.04) rotate(2deg); } }",
	"    @keyframes m3e-heart { 0%, 66%, 100% { transform: scale(1); } 74% { transform: scale(1.09); } 82% { transform: scale(1); } 89% { transform: scale(1.06); } }",
	"    @keyframes m3e-float { from { transform: translateY(0.7px); } to { transform: translateY(-1.2px); } }",
	"    @keyframes m3e-breathe { from { transform: scale(0.97); } to { transform: scale(1.05); } }",
	"    @media (prefers-reduced-motion: reduce) {",
	"      .tile, .medallion-in, .copy-in, .wm-spin-cw, .wm-spin-ccw, .frame-spin-cw, .frame-spin-ccw, .frame-breathe, .icon-pulse-github, .icon-float-kofi, .icon-breathe { animation: none; opacity: 1; transform: none; }",
	"    }",
].join("\n");

function buildWallColorCss(expressive, isDark) {
	if (!expressive) {
		return isDark
			? [
					"    .tier-heading { fill: #8b949e; }",
					"    .sponsor-name { fill: #e6edf3; }",
					"    .sponsor-login { fill: #8b949e; }",
					"    .avatar-ring { stroke: #30363d; }",
					"    .avatar-ring-featured { stroke: #db61a2; stroke-opacity: 0.65; }",
					"    .avatar-fallback, .avatar-fallback-featured { fill: #161b22; }",
					"    .avatar-initial, .avatar-initial-featured { fill: #8b949e; }",
				].join("\n")
			: [
					"    .tier-heading { fill: #656d76; }",
					"    .sponsor-name { fill: #1f2328; }",
					"    .sponsor-login { fill: #656d76; }",
					"    .avatar-ring { stroke: #d0d7de; }",
					"    .avatar-ring-featured { stroke: #bf3989; stroke-opacity: 0.55; }",
					"    .avatar-fallback, .avatar-fallback-featured { fill: #f6f8fa; }",
					"    .avatar-initial, .avatar-initial-featured { fill: #57606a; }",
				].join("\n");
	}
	const s = isDark ? EXPRESSIVE_SURFACE.dark : EXPRESSIVE_SURFACE.light;
	return isDark
		? [
				`    .tier-pill { fill: ${s.tierPillBg}; }`,
				`    .tier-heading { fill: ${s.tierPillText}; }`,
				`    .sponsor-name { fill: ${s.title}; }`,
				`    .sponsor-login { fill: ${s.sub}; }`,
				"    .avatar-ring { fill: none; }",
				`    .avatar-fallback { fill: ${s.card}; }`,
				"    .avatar-ring-featured, .avatar-fallback-featured, .f-cw, .f-ccw { fill: #2c1726; }",
				`    .avatar-initial { fill: ${s.title}; }`,
				"    .avatar-initial-featured { fill: #f472b6; }",
			].join("\n")
		: [
				`    .tier-pill { fill: ${s.tierPillBg}; }`,
				`    .tier-heading { fill: ${s.tierPillText}; }`,
				`    .sponsor-name { fill: ${s.title}; }`,
				`    .sponsor-login { fill: ${s.sub}; }`,
				"    .avatar-ring { fill: none; }",
				`    .avatar-fallback { fill: ${s.card}; }`,
				"    .avatar-ring-featured, .avatar-fallback-featured, .f-cw, .f-ccw { fill: #fce2f0; }",
				`    .avatar-initial { fill: ${s.title}; }`,
				"    .avatar-initial-featured { fill: #be185d; }",
			].join("\n");
}

const WALL_TYPOGRAPHY_CSS = Object.freeze({
	classic: [
		"    .tier-heading { font-size: 12px; font-weight: 500; }",
		"    .sponsor-name { font-size: 12px; font-weight: 500; text-anchor: middle; }",
		"    .sponsor-login { font-size: 11px; font-weight: 400; text-anchor: middle; }",
		"    .avatar-ring { fill: none; stroke-width: 1.25; }",
		"    .avatar-ring-featured { fill: none; stroke-width: 1.5; }",
		"    .avatar-initial, .avatar-initial-featured { font-weight: 600; text-anchor: middle; }",
	].join("\n"),
	expressive: [
		"    .tier-heading { font-size: 12px; font-weight: 600; letter-spacing: 0.015em; }",
		"    .sponsor-name { font-size: 12px; font-weight: 600; letter-spacing: -0.01em; text-anchor: middle; }",
		"    .sponsor-login { font-size: 11px; font-weight: 500; text-anchor: middle; }",
		"    .avatar-initial, .avatar-initial-featured { font-weight: 700; text-anchor: middle; }",
	].join("\n"),
});

/** Emits scoped CSS strictly for sponsors wall SVGs (`mode`: `"auto" | "light" | "dark"`). */
export function renderWallStyle(theme = DEFAULT_THEME, mode = "auto") {
	const expressive = normalizeTheme(theme) === SVG_THEMES.EXPRESSIVE;
	const baseCss = [
		FONT_RULE,
		expressive ? WALL_MOTION_CSS : "",
		expressive ? WALL_TYPOGRAPHY_CSS.expressive : WALL_TYPOGRAPHY_CSS.classic,
	]
		.filter(Boolean)
		.join("\n");
	const lightCss = buildWallColorCss(expressive, false);
	const darkCss = buildWallColorCss(expressive, true);
	return wrapThemeCss(baseCss, lightCss, darkCss, mode);
}

function buildExpressiveCardColors(normPlatform, isDark) {
	const palette = (
		PLATFORM_PALETTES[normPlatform] || PLATFORM_PALETTES.github
	).expressive;
	const c = isDark ? palette.dark : palette.light;
	const wmOpacity = isDark ? "0.1" : "0.09";
	const washPeak = isDark ? "0.15" : "0.12";
	const washMid = isDark ? "0.055" : "0.045";
	return [
		`    .cta-card-${normPlatform} { fill: ${c.card}; }`,
		`    .cta-wash-peak-${normPlatform} { stop-color: ${c.watermark}; stop-opacity: ${washPeak}; }`,
		`    .cta-wash-mid-${normPlatform} { stop-color: ${c.watermark}; stop-opacity: ${washMid}; }`,
		`    .cta-wash-end-${normPlatform} { stop-color: ${c.watermark}; stop-opacity: 0; }`,
		`    .cta-title, .cta-title-${normPlatform} { fill: ${c.title}; }`,
		`    .cta-sub, .cta-sub-${normPlatform} { fill: ${c.sub}; }`,
		`    .cta-watermark-${normPlatform} { fill: ${c.watermark}; fill-opacity: ${wmOpacity}; }`,
		`    .cta-slot-${normPlatform} { fill: ${c.slot}; }`,
		`    .cta-icon-${normPlatform} { fill: ${c.icon}; }`,
		`    .cta-pill-${normPlatform} { fill: ${c.pill}; }`,
		`    .cta-pill-text-${normPlatform} { fill: ${c.pillText}; }`,
	].join("\n");
}

function buildClassicCardColors(normPlatform, isDark) {
	const palette = (
		PLATFORM_PALETTES[normPlatform] || PLATFORM_PALETTES.github
	).classic;
	const c = isDark ? palette.dark : palette.light;
	const fillOpacity = isDark ? "0.14" : "0.1";
	const strokeOpacity = isDark ? "0.45" : "0.35";
	return [
		isDark
			? "    .cta-card { fill: #161b22; stroke: #30363d; }"
			: "    .cta-card { fill: #f6f8fa; stroke: #d0d7de; }",
		isDark ? "    .cta-title { fill: #e6edf3; }" : "    .cta-title { fill: #1f2328; }",
		isDark ? "    .cta-sub { fill: #8b949e; }" : "    .cta-sub { fill: #656d76; }",
		`    .cta-slot-${normPlatform} { fill: ${c.accent}; fill-opacity: ${fillOpacity}; stroke: ${c.accent}; }`,
		`    .cta-icon-${normPlatform} { fill: ${c.accent}; }`,
		`    .cta-pill-${normPlatform} { fill: ${c.accent}; fill-opacity: ${fillOpacity}; stroke: ${c.accent}; stroke-opacity: ${strokeOpacity}; }`,
		`    .cta-pill-text-${normPlatform} { fill: ${c.pillText}; }`,
	].join("\n");
}

function buildCardTypographyCss(expressive, normPlatform) {
	if (!expressive) {
		return [
			"    .cta-card { stroke-width: 1; }",
			"    .cta-title { font-size: 13px; font-weight: 600; }",
			"    .cta-sub { font-size: 11px; font-weight: 400; }",
			`    .cta-slot-${normPlatform} { stroke-width: 1.25; stroke-dasharray: 3 3; }`,
			`    .cta-pill-${normPlatform} { stroke-width: 1; }`,
			`    .cta-pill-text-${normPlatform} { font-size: 12px; font-weight: 600; }`,
		].join("\n");
	}
	return [
		"    .cta-title { font-size: 16px; font-weight: 600; letter-spacing: -0.015em; }",
		"    .cta-sub { font-size: 12px; font-weight: 400; }",
		`    .cta-pill-text-${normPlatform} { font-size: 12px; font-weight: 600; letter-spacing: -0.01em; }`,
	].join("\n");
}

/** Emits scoped CSS strictly for a single platform CTA card SVG (`mode`: `"auto" | "light" | "dark"`). */
export function renderCardStyle(
	theme = DEFAULT_THEME,
	mode = "auto",
	platform = "github",
) {
	const expressive = normalizeTheme(theme) === SVG_THEMES.EXPRESSIVE;
	const normPlatform = normalizePlatform(platform);
	const baseCss = [
		FONT_RULE,
		expressive ? CARD_MOTION_CSS : "",
		buildCardTypographyCss(expressive, normPlatform),
	]
		.filter(Boolean)
		.join("\n");
	const lightCss = expressive
		? buildExpressiveCardColors(normPlatform, false)
		: buildClassicCardColors(normPlatform, false);
	const darkCss = expressive
		? buildExpressiveCardColors(normPlatform, true)
		: buildClassicCardColors(normPlatform, true);
	return wrapThemeCss(baseCss, lightCss, darkCss, mode);
}

function buildCombinedStyle(expressive, mode = "auto") {
	const platforms = ["github", "kofi"];
	const baseParts = [
		FONT_RULE,
		expressive ? WALL_MOTION_CSS : "",
		expressive ? CARD_MOTION_CSS : "",
		expressive ? WALL_TYPOGRAPHY_CSS.expressive : WALL_TYPOGRAPHY_CSS.classic,
		...platforms.map((p) => buildCardTypographyCss(expressive, p)),
	].filter(Boolean);
	const lightParts = [
		buildWallColorCss(expressive, false),
		...platforms.map((p) =>
			expressive
				? buildExpressiveCardColors(p, false)
				: buildClassicCardColors(p, false),
		),
	];
	const darkParts = [
		buildWallColorCss(expressive, true),
		...platforms.map((p) =>
			expressive
				? buildExpressiveCardColors(p, true)
				: buildClassicCardColors(p, true),
		),
	];
	return wrapThemeCss(
		baseParts.join("\n"),
		lightParts.join("\n"),
		darkParts.join("\n"),
		mode,
	);
}

const SVG_STYLE_CLASSIC = buildCombinedStyle(false, "auto");
const SVG_STYLE_EXPRESSIVE = buildCombinedStyle(true, "auto");
export const SVG_STYLE = SVG_STYLE_EXPRESSIVE;

/** Backward-compatible combined style helper (prefer scoped `renderWallStyle` / `renderCardStyle`). */
export function renderStyle({ theme = DEFAULT_THEME, mode = "auto" } = {}) {
	const resolvedMode = normalizeThemeMode(mode);
	const expressive = normalizeTheme(theme) === SVG_THEMES.EXPRESSIVE;
	if (resolvedMode === SVG_THEME_MODES.AUTO) {
		return expressive ? SVG_STYLE_EXPRESSIVE : SVG_STYLE_CLASSIC;
	}
	return buildCombinedStyle(expressive, resolvedMode);
}
