// biome-ignore lint/suspicious/noControlCharactersInRegex: strips XML 1.0 illegal control characters
const INVALID_XML_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;
const XML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" };
const SAFE_DATA_URI_RE = /^data:image\/(png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i;
const GRAPHEME_SEGMENTER = new Intl.Segmenter("en", { granularity: "grapheme" });
const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
const WIDE_CJK_RE =
	/[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/;

const f2 = (n) => n.toFixed(2);
const fn = (n) => Number(n.toFixed(2));

/** Escapes XML metacharacters and strips disallowed XML 1.0 control characters. */
export function escapeXml(text) {
	return String(text ?? "")
		.toWellFormed()
		.replace(INVALID_XML_CHARS_RE, "")
		.replace(/[&<>'"]/g, (ch) => XML_ESCAPES[ch]);
}

/** Validates an inline raster avatar data URI against a strict allowlist (blocks SVG/XML injection). */
export function validateDataUri(uri) {
	const clean = String(uri || "").trim();
	return clean && SAFE_DATA_URI_RE.test(clean) ? clean : "";
}

/** Allows only http: or https: URLs with a hostname (blocks javascript:/data:/file: XSS). */
export function sanitizeHttpUrl(url) {
	const clean = String(url || "").trim();
	if (!clean || !URL.canParse(clean)) return "";
	const { protocol, hostname } = new URL(clean);
	return (protocol === "https:" || protocol === "http:") && hostname ? clean : "";
}

const segmentGraphemes = (text) =>
	Array.from(GRAPHEME_SEGMENTER.segment(String(text ?? "").replace(INVALID_XML_CHARS_RE, "")), (s) => s.segment);

/** Extracts the first full Unicode grapheme cluster (preserving flags, ZWJ emoji, and combining marks). */
export function firstInitial(text) {
	const trimmed = String(text || "").replace(INVALID_XML_CHARS_RE, "").trim();
	const first = trimmed ? segmentGraphemes(trimmed)[0] || "" : "";
	return !first || EMOJI_RE.test(first) ? first : first.toLocaleUpperCase("en");
}

function graphemeVisualWidth(g) {
	if (EMOJI_RE.test(g)) return 1.9;
	if (WIDE_CJK_RE.test(g)) return 1.85;
	if (/^[ilI1jft.,:;!'|()[\] \u00B7]$/.test(g)) return 0.55;
	if (/^[MWQG@%#&]$/.test(g)) return 1.3;
	return /^[A-Z]$/.test(g) ? 1.12 : 1.0;
}

/** Estimates normalized visual width in average-Latin character units (CJK/emoji/wide-Latin aware). */
export function estimateVisualWidth(text) {
	return segmentGraphemes(text).reduce((sum, g) => sum + graphemeVisualWidth(g), 0);
}

/** Estimates rendered pixel width for system sans-serif text. */
export function estimatePixelWidth(text, fontSize = 12, bold = false) {
	return estimateVisualWidth(text) * fontSize * (bold ? 0.59 : 0.55);
}

/** Truncates `text` by grapheme visual width so CJK, emoji, and wide Latin never overflow cells. */
export function truncateLabel(text, maxUnits) {
	const graphemes = segmentGraphemes(text);
	const limit = Math.max(1, Number(maxUnits) || 1);
	if (graphemes.reduce((sum, g) => sum + graphemeVisualWidth(g), 0) <= limit) return graphemes.join("");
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
	return truncateLabel(text, Math.max(2, maxPx / (fontSize * (bold ? 0.59 : 0.55))));
}

function buildScallopPath(cx = 0, cy = 0, r = 22, lobes = 8, amp = 0.058, phase = 0) {
	const count = lobes * 2;
	const step = Math.PI / lobes;
	const handle = (4 / 3) * Math.tan(step / 4);
	const rBase = r / (1 + amp);
	const pts = Array.from({ length: count }, (_, i) => {
		const theta = phase + i * step;
		const rad = rBase * (1 + (i % 2 === 0 ? amp : -amp));
		const cos = Math.cos(theta);
		const sin = Math.sin(theta);
		return { x: cx + rad * cos, y: cy + rad * sin, tx: -rad * sin * handle, ty: rad * cos * handle };
	});
	const segs = pts.map((c, i) => {
		const n = pts[(i + 1) % count];
		return `C ${f2(c.x + c.tx)} ${f2(c.y + c.ty)} ${f2(n.x - n.tx)} ${f2(n.y - n.ty)} ${f2(n.x)} ${f2(n.y)}`;
	});
	return `M ${f2(pts[0].x)} ${f2(pts[0].y)} ${segs.join(" ")} Z`;
}

/** Builds an SVG path for an asymmetric rounded rectangle (M3E Connected Group & Arch corners). */
export function buildAsymmetricRectPath(x, y, w, h, { tl = 20, tr = 20, br = 20, bl = 20 } = {}) {
	const maxR = Math.max(0, Math.min(w, h) / 2);
	const clamp = (v) => Math.min(maxR, Math.max(0, Number.isFinite(Number(v)) ? Number(v) : 0));
	const [rTL, rTR, rBR, rBL] = [tl, tr, br, bl].map(clamp);
	const x1 = x + w;
	const y1 = y + h;
	const arc = (r, tx, ty) => (r ? `A ${fn(r)} ${fn(r)} 0 0 1 ${fn(tx)} ${fn(ty)}` : "");
	return [
		`M ${fn(x + rTL)} ${fn(y)}`, `H ${fn(x1 - rTR)}`, arc(rTR, x1, y + rTR),
		`V ${fn(y1 - rBR)}`, arc(rBR, x1 - rBR, y1), `H ${fn(x + rBL)}`,
		arc(rBL, x, y1 - rBL), `V ${fn(y + rTL)}`, arc(rTL, x + rTL, y), "Z",
	].filter(Boolean).join(" ");
}

function buildPuffyDiamondPath(cx, cy, r) {
	const k = 0.22 * r;
	const cardinals = [[0, -1], [1, 0], [0, 1], [-1, 0]];
	const segs = cardinals.map(([ax, ay], i) => {
		const [bx, by] = cardinals[(i + 1) % 4];
		return `C ${f2(cx + ax * r + bx * k)} ${f2(cy + ay * r + by * k)} ${f2(cx + bx * r + ax * k)} ${f2(cy + by * r + ay * k)} ${f2(cx + bx * r)} ${f2(cy + by * r)}`;
	});
	return `M ${f2(cx)} ${f2(cy - r)} ${segs.join(" ")} Z`;
}

function buildGemPath(cx, cy, r) {
	const verts = [[-0.56, -0.92], [0.56, -0.92], [0.98, -0.28], [0.64, 0.72], [0, 1.02], [-0.64, 0.72], [-0.98, -0.28]]
		.map(([dx, dy]) => [cx + dx * r, cy + dy * r]);
	const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
	const parts = verts.flatMap((curr, i) => {
		const start = lerp(curr, verts[(i - 1 + verts.length) % verts.length], 0.22);
		const end = lerp(curr, verts[(i + 1) % verts.length], 0.22);
		return [`${i === 0 ? "M" : "L"} ${f2(start[0])} ${f2(start[1])}`, `Q ${f2(curr[0])} ${f2(curr[1])} ${f2(end[0])} ${f2(end[1])}`];
	});
	return `${parts.join(" ")} Z`;
}

const COOKIE9 = [9, 0.105, -Math.PI / 2];
const CLOVER4 = [4, 0.14, Math.PI / 4];
const SUNNY12 = [12, 0.1, 0];
const LOBED_SPECS = Object.freeze({
	cookie: COOKIE9, cookie9: COOKIE9, softBurst: [10, 0.14, 0],
	clover: CLOVER4, clover4: CLOVER4, flower: [8, 0.115, 0], sunny: SUNNY12, cookie12: SUNNY12,
});

/** Builds a Material 3 Expressive (November 2025/2026 spec) shape path centered at (cx, cy) inside radius r. */
export function buildM3EShape(kind, cx = 0, cy = 0, r = 22) {
	if (kind === "arch") {
		const br = r * 0.34;
		return buildAsymmetricRectPath(cx - r, cy - r, r * 2, r * 2, { tl: r, tr: r, br, bl: br });
	}
	if (kind === "puffyDiamond") return buildPuffyDiamondPath(cx, cy, r);
	if (kind === "gem") return buildGemPath(cx, cy, r);
	const spec = Object.hasOwn(LOBED_SPECS, kind) ? LOBED_SPECS[kind] : [8, 0.085, 0];
	return buildScallopPath(cx, cy, r, ...spec);
}
