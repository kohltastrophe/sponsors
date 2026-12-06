// biome-ignore lint/suspicious/noControlCharactersInRegex: strips XML 1.0 illegal control characters
const INVALID_XML_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;

const SAFE_DATA_URI_RE =
	/^data:image\/(png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i;

const GRAPHEME_SEGMENTER = new Intl.Segmenter("en", {
	granularity: "grapheme",
});

const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
const WIDE_CJK_RE =
	/[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/;
const NARROW_CHAR_RE = /^[ilI1jft.,:;!'|()[\] \u00B7]$/;
const WIDE_LATIN_RE = /^[MWQG@%#&]$/;
const UPPER_LATIN_RE = /^[A-Z]$/;

/** Escapes XML metacharacters and strips disallowed XML 1.0 control characters. */
export function escapeXml(text) {
	return String(text ?? "")
		.toWellFormed()
		.replace(INVALID_XML_CHARS_RE, "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#x27;");
}

/** Validates an inline raster avatar data URI against a strict allowlist (blocks SVG/XML injection). */
export function validateDataUri(uri) {
	const clean = String(uri || "").trim();
	if (!clean) return "";
	return SAFE_DATA_URI_RE.test(clean) ? clean : "";
}

/** Allows only http: or https: URLs with a hostname (blocks javascript:/data:/file: XSS). */
export function sanitizeHttpUrl(url) {
	const clean = String(url || "").trim();
	if (!clean || !URL.canParse(clean)) return "";
	const parsed = new URL(clean);
	if (
		(parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
		!parsed.hostname
	) {
		return "";
	}
	return clean;
}

function segmentGraphemes(text) {
	const cleaned = String(text ?? "").replace(INVALID_XML_CHARS_RE, "");
	return Array.from(GRAPHEME_SEGMENTER.segment(cleaned), (s) => s.segment);
}

/** Extracts the first full Unicode grapheme cluster (preserving flags, ZWJ emoji, and combining marks). */
export function firstInitial(text) {
	const trimmed = String(text || "")
		.replace(INVALID_XML_CHARS_RE, "")
		.trim();
	if (!trimmed) return "";
	const first = segmentGraphemes(trimmed)[0] || "";
	if (!first) return "";
	if (EMOJI_RE.test(first)) return first;
	return first.toLocaleUpperCase("en");
}

function graphemeVisualWidth(grapheme) {
	if (EMOJI_RE.test(grapheme)) return 1.9;
	if (WIDE_CJK_RE.test(grapheme)) return 1.85;
	if (NARROW_CHAR_RE.test(grapheme)) return 0.55;
	if (WIDE_LATIN_RE.test(grapheme)) return 1.3;
	if (UPPER_LATIN_RE.test(grapheme)) return 1.12;
	return 1.0;
}

/** Estimates normalized visual width in average-Latin character units (CJK/emoji/wide-Latin aware). */
export function estimateVisualWidth(text) {
	let total = 0;
	for (const g of segmentGraphemes(text)) {
		total += graphemeVisualWidth(g);
	}
	return total;
}

/** Estimates rendered pixel width for system sans-serif text. */
export function estimatePixelWidth(text, fontSize = 12, bold = false) {
	return estimateVisualWidth(text) * fontSize * (bold ? 0.59 : 0.55);
}

/** Truncates `text` by grapheme visual width so CJK, emoji, and wide Latin never overflow cells. */
export function truncateLabel(text, maxUnits) {
	const graphemes = segmentGraphemes(text);
	const limit = Math.max(1, Number(maxUnits) || 1);
	let total = 0;
	for (const g of graphemes) {
		total += graphemeVisualWidth(g);
	}
	if (total <= limit) return graphemes.join("");

	const budget = Math.max(0, limit - 1.0);
	let acc = 0;
	let out = "";
	for (const g of graphemes) {
		const w = graphemeVisualWidth(g);
		if (acc + w > budget) break;
		out += g;
		acc += w;
	}
	return `${out.trimEnd()}…`;
}

/** Truncates `text` to fit within a maximum pixel width at `fontSize`. */
export function truncateToPixelWidth(text, maxPx, fontSize = 12, bold = false) {
	const unitPx = fontSize * (bold ? 0.59 : 0.55);
	const maxUnits = Math.max(2, maxPx / unitPx);
	return truncateLabel(text, maxUnits);
}

/** Builds a smooth closed Material 3 Expressive scalloped/cookie path inside radius `r`. */
function buildScallopPath(
	cx = 0,
	cy = 0,
	r = 22,
	lobes = 8,
	amplitude = 0.058,
	phase = 0,
) {
	const count = lobes * 2;
	const step = Math.PI / lobes;
	const handleFactor = (4 / 3) * Math.tan(step / 4);
	const rBase = r / (1 + amplitude);
	const pts = [];
	for (let i = 0; i < count; i++) {
		const theta = phase + i * step;
		const rad = rBase * (1 + (i % 2 === 0 ? amplitude : -amplitude));
		const cos = Math.cos(theta);
		const sin = Math.sin(theta);
		pts.push({
			x: cx + rad * cos,
			y: cy + rad * sin,
			tx: -rad * sin * handleFactor,
			ty: rad * cos * handleFactor,
		});
	}
	const parts = [`M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`];
	for (let i = 0; i < count; i++) {
		const curr = pts[i];
		const next = pts[(i + 1) % count];
		const c1x = (curr.x + curr.tx).toFixed(2);
		const c1y = (curr.y + curr.ty).toFixed(2);
		const c2x = (next.x - next.tx).toFixed(2);
		const c2y = (next.y - next.ty).toFixed(2);
		parts.push(
			`C ${c1x} ${c1y} ${c2x} ${c2y} ${next.x.toFixed(2)} ${next.y.toFixed(2)}`,
		);
	}
	parts.push("Z");
	return parts.join(" ");
}

/** Builds an SVG path for an asymmetric rounded rectangle (M3E Connected Group & Arch corners). */
export function buildAsymmetricRectPath(
	x,
	y,
	w,
	h,
	{ tl = 20, tr = 20, br = 20, bl = 20 } = {},
) {
	const maxR = Math.min(w, h) / 2;
	const rTL = Math.min(maxR, Math.max(0, tl));
	const rTR = Math.min(maxR, Math.max(0, tr));
	const rBR = Math.min(maxR, Math.max(0, br));
	const rBL = Math.min(maxR, Math.max(0, bl));
	const x1 = x + w;
	const y1 = y + h;
	const f = (n) => Number(n.toFixed(2));
	return [
		`M ${f(x + rTL)} ${f(y)}`,
		`H ${f(x1 - rTR)}`,
		rTR ? `A ${f(rTR)} ${f(rTR)} 0 0 1 ${f(x1)} ${f(y + rTR)}` : "",
		`V ${f(y1 - rBR)}`,
		rBR ? `A ${f(rBR)} ${f(rBR)} 0 0 1 ${f(x1 - rBR)} ${f(y1)}` : "",
		`H ${f(x + rBL)}`,
		rBL ? `A ${f(rBL)} ${f(rBL)} 0 0 1 ${f(x)} ${f(y1 - rBL)}` : "",
		`V ${f(y + rTL)}`,
		rTL ? `A ${f(rTL)} ${f(rTL)} 0 0 1 ${f(x + rTL)} ${f(y)}` : "",
		"Z",
	]
		.filter(Boolean)
		.join(" ");
}

function buildPuffyDiamondPath(cx, cy, r) {
	// Distinct M3E cushion-diamond: convex bowed diagonal facets with softly rounded cardinal tips
	const k = 0.22 * r;
	const top = [cx, cy - r];
	const right = [cx + r, cy];
	const bottom = [cx, cy + r];
	const left = [cx - r, cy];
	return [
		`M ${top[0].toFixed(2)} ${top[1].toFixed(2)}`,
		`C ${(cx + k).toFixed(2)} ${(cy - r).toFixed(2)} ${(cx + r).toFixed(2)} ${(cy - k).toFixed(2)} ${right[0].toFixed(2)} ${right[1].toFixed(2)}`,
		`C ${(cx + r).toFixed(2)} ${(cy + k).toFixed(2)} ${(cx + k).toFixed(2)} ${(cy + r).toFixed(2)} ${bottom[0].toFixed(2)} ${bottom[1].toFixed(2)}`,
		`C ${(cx - k).toFixed(2)} ${(cy + r).toFixed(2)} ${(cx - r).toFixed(2)} ${(cy + k).toFixed(2)} ${left[0].toFixed(2)} ${left[1].toFixed(2)}`,
		`C ${(cx - r).toFixed(2)} ${(cy - k).toFixed(2)} ${(cx - k).toFixed(2)} ${(cy - r).toFixed(2)} ${top[0].toFixed(2)} ${top[1].toFixed(2)}`,
		"Z",
	].join(" ");
}

function buildRoundedVerticesPath(verts, roundness = 0.18) {
	const count = verts.length;
	const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
	const parts = [];
	for (let i = 0; i < count; i++) {
		const prev = verts[(i - 1 + count) % count];
		const curr = verts[i];
		const next = verts[(i + 1) % count];
		const start = lerp(curr, prev, roundness);
		const end = lerp(curr, next, roundness);
		parts.push(
			i === 0
				? `M ${start[0].toFixed(2)} ${start[1].toFixed(2)}`
				: `L ${start[0].toFixed(2)} ${start[1].toFixed(2)}`,
		);
		parts.push(
			`Q ${curr[0].toFixed(2)} ${curr[1].toFixed(2)} ${end[0].toFixed(2)} ${end[1].toFixed(2)}`,
		);
	}
	parts.push("Z");
	return parts.join(" ");
}

function buildGemPath(cx, cy, r) {
	// Authentic M3E 7-vertex flat-crown faceted jewel/gem (synced with kohltastrophe)
	const verts = [
		[cx - 0.56 * r, cy - 0.92 * r],
		[cx + 0.56 * r, cy - 0.92 * r],
		[cx + 0.98 * r, cy - 0.28 * r],
		[cx + 0.64 * r, cy + 0.72 * r],
		[cx, cy + 1.02 * r],
		[cx - 0.64 * r, cy + 0.72 * r],
		[cx - 0.98 * r, cy - 0.28 * r],
	];
	return buildRoundedVerticesPath(verts, 0.22);
}

const LOBED_SHAPE_SPECS = Object.freeze({
	cookie: { lobes: 9, amplitude: 0.105, phase: -Math.PI / 2 },
	cookie9: { lobes: 9, amplitude: 0.105, phase: -Math.PI / 2 },
	softBurst: { lobes: 10, amplitude: 0.14, phase: 0 },
	clover: { lobes: 4, amplitude: 0.14, phase: Math.PI / 4 },
	clover4: { lobes: 4, amplitude: 0.14, phase: Math.PI / 4 },
	flower: { lobes: 8, amplitude: 0.115, phase: 0 },
	sunny: { lobes: 12, amplitude: 0.1, phase: 0 },
	cookie12: { lobes: 12, amplitude: 0.1, phase: 0 },
});

/** Builds a Material 3 Expressive (November 2025/2026 spec) shape path centered at (cx, cy) inside radius r. */
export function buildM3EShape(kind, cx = 0, cy = 0, r = 22) {
	if (kind === "arch") {
		const br = r * 0.34;
		return buildAsymmetricRectPath(cx - r, cy - r, r * 2, r * 2, {
			tl: r,
			tr: r,
			br,
			bl: br,
		});
	}
	if (kind === "puffyDiamond") return buildPuffyDiamondPath(cx, cy, r);
	if (kind === "gem") return buildGemPath(cx, cy, r);
	const spec = LOBED_SHAPE_SPECS[kind];
	if (spec) {
		return buildScallopPath(cx, cy, r, spec.lobes, spec.amplitude, spec.phase);
	}
	return buildScallopPath(cx, cy, r, 8, 0.085, 0);
}
