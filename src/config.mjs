import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

export const GRAPHQL_URL = "https://api.github.com/graphql";
export const OPENCOLLECTIVE_GRAPHQL_URL = "https://api.opencollective.com/graphql/v2";
export const USER_AGENT = "sponsors-svg/1.0";
export const DEFAULT_FUNDING_PATH = ".github/FUNDING.yml";
export const DEFAULT_EXTRA_PATH = ".github/sponsors.json";
export const DEFAULT_KOFI_URL = "https://ko-fi.com";
export const FEATURED_THRESHOLD = 25;
export const ACTIVE_WINDOW_DAYS = 35;
export const DEFAULT_MAX_SVG_BYTES = 3_800_000;

export const PLATFORMS = Object.freeze({
	GITHUB: "github", KOFI: "kofi", OPENCOLLECTIVE: "opencollective", POLAR: "polar", PATREON: "patreon",
});

export const KOFI_TIER_PRICES = Object.freeze({
	"$1 a month": 1, "$5 a month": 5, "$25 a month": 25,
	supporter: 1, backer: 5, featured: 25, "featured sponsor": 25,
});
export const CURRENCY_TO_USD = Object.freeze({
	USD: 1.0, EUR: 1.08, GBP: 1.27, CAD: 0.73, AUD: 0.66,
	NZD: 0.6, CHF: 1.13, SGD: 0.74, HKD: 0.13, SEK: 0.095,
	NOK: 0.092, DKK: 0.145, PLN: 0.25, BRL: 0.18, MXN: 0.05,
	TWD: 0.031, INR: 0.012, JPY: 0.0067, KRW: 0.00073,
});

const mkPreset = (avatar_size, cell_w, cell_h, cols, featured, max_chars, show_labels) =>
	Object.freeze({ avatar_size, cell_w, cell_h, cols, featured, max_chars, show_labels });

export const TIER_PRESETS = Object.freeze({
	xs: mkPreset(36, 50, 50, 9, false, 10, false),
	sm: mkPreset(42, 70, 70, 7, false, 10, true),
	base: mkPreset(46, 78, 74, 6, false, 11, true),
	md: mkPreset(54, 82, 82, 6, true, 12, true),
	lg: mkPreset(64, 96, 92, 5, true, 14, true),
	xl: mkPreset(76, 112, 106, 4, true, 16, true),
});

export const EMAIL_DOMAINS_IGNORE = new Set(
	"gmail googlemail yahoo outlook hotmail icloud proton protonmail aol live msn kofi ko-fi".split(" "),
);
export const ANONYMOUS_NAMES = new Set([
	"anonymous", "someone", "supporter", "a supporter", "anon", "unknown", "private", "n/a", "none",
]);
export const ALLOWED_SPONSOR_HOSTS = new Set(
	"github.com www.github.com ko-fi.com www.ko-fi.com opencollective.com www.opencollective.com".split(" "),
);

export const KOFI_TEST_TRANSACTION_ID = "00000000-1111-2222-3333-444444444444";
export const KOFI_TEST_EMAIL = "jo.example@example.com";
export const KOFI_TEST_EMAIL_SHA256 = createHash("sha256").update(KOFI_TEST_EMAIL).digest("hex");

const cleanStr = (v, fallback = "") => String(v || fallback).trim();
const envOrInput = (key) =>
	process.env[`SPONSORS_${key.toUpperCase().replaceAll("-", "_")}`] || getInput(key);

/** Reads a GitHub Action input from `INPUT_FOO-BAR` (`node24`) or `INPUT_FOO_BAR`. */
export function getInput(name) {
	const upper = name.toUpperCase();
	const hyphenVal = process.env[`INPUT_${upper}`];
	if (typeof hyphenVal === "string" && hyphenVal.trim() !== "") return hyphenVal.trim();
	const underscoreVal = process.env[`INPUT_${upper.replaceAll("-", "_")}`];
	if (typeof underscoreVal === "string") return underscoreVal.trim();
	return typeof hyphenVal === "string" ? hyphenVal.trim() : "";
}

const finiteNum = (v, fallback) => {
	const n = v != null ? Number(v) : Number.NaN;
	return Number.isFinite(n) ? n : fallback;
};

const positiveInt = (v, fallback) => {
	const n = v != null ? Math.trunc(Number(v)) : Number.NaN;
	return Number.isFinite(n) && n >= 1 ? n : fallback;
};

export class Sponsor {
	constructor(raw) {
		this.login = cleanStr(raw.login);
		this.name = cleanStr(raw.name, this.login);
		this.avatar_url = cleanStr(raw.avatar_url);
		this.url = cleanStr(raw.url);
		this.monthly_dollars = finiteNum(raw.monthly_dollars, 0);
		this.is_one_time = Boolean(raw.is_one_time);
		this.avatar_data_uri = cleanStr(raw.avatar_data_uri);
		this.platform = cleanStr(raw.platform, "github");
		this.tier_unknown = Boolean(raw.tier_unknown);
		this.is_past = Boolean(raw.is_past);
		Object.freeze(this);
	}
}

export class SponsorsConfig {
	constructor(raw = {}) {
		this.featured_threshold = finiteNum(raw.featured_threshold, FEATURED_THRESHOLD);
		this.active_window_days = positiveInt(raw.active_window_days, ACTIVE_WINDOW_DAYS);
		this.kofi_tiers = { ...(raw.kofi_tiers || KOFI_TIER_PRICES) };
		this.allowed_hosts = new Set(raw.allowed_hosts || ALLOWED_SPONSOR_HOSTS);
		this.exclude = new Set(
			Array.from(raw.exclude || [], (x) => cleanStr(x).toLowerCase()).filter(Boolean),
		);
		this.overrides = normalizeOverridesMap(raw.overrides);
		this.tiers = Array.isArray(raw.tiers) ? raw.tiers : null;
		this.include_past = Boolean(raw.include_past);
		this.split_themes = raw.split_themes === undefined ? true : Boolean(raw.split_themes);
		this.tier_label_align = normalizeTierLabelAlign(raw.tier_label_align ?? "center");
		this.max_width = positiveInt(raw.max_width, null);
		this.max_svg_bytes = positiveInt(raw.max_svg_bytes, DEFAULT_MAX_SVG_BYTES);
		Object.freeze(this);
	}
}

export function expandAllowedHosts(hosts) {
	const merged = new Set(ALLOWED_SPONSOR_HOSTS);
	for (const raw of hosts || []) {
		const host = cleanStr(raw).toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
		if (!host) continue;
		merged.add(host);
		if (!host.startsWith("www.")) merged.add(`www.${host}`);
	}
	return merged;
}

const parseBoolOpt = (explicit, key, docVal, defaultVal = false) => {
	if (explicit != null) return Boolean(explicit);
	const clean = cleanStr(envOrInput(key)).toLowerCase();
	if (clean === "true" || clean === "1") return true;
	if (clean === "false" || clean === "0") return false;
	return docVal != null ? Boolean(docVal) : defaultVal;
};

const parseIntOpt = (explicit, key, docVal, fallback) => {
	const raw = explicit ?? (cleanStr(envOrInput(key)) || docVal);
	if (raw == null || raw === "") return fallback;
	const num = Number(raw);
	return Number.isFinite(num) ? Math.trunc(num) : fallback;
};

function mergeKofiTiers(docTiers) {
	const merged = { ...KOFI_TIER_PRICES };
	const envTiers = cleanStr(process.env.SPONSORS_KOFI_TIERS);
	for (const src of [docTiers, envTiers ? JSON.parse(envTiers) : null]) {
		if (!src || typeof src !== "object") continue;
		for (const [k, v] of Object.entries(src)) {
			const n = Number(v);
			if (Number.isFinite(n)) merged[cleanStr(k).toLowerCase()] = Math.trunc(n);
		}
	}
	return merged;
}

export function loadSponsorsConfig(configPath = null, opts = {}) {
	const parsed = configPath && existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf-8")) : null;
	const rawDoc = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
	const envHosts = cleanStr(process.env.SPONSORS_ALLOWED_HOSTS);
	const envExclude = cleanStr(envOrInput("exclude"));
	const overrides = normalizeOverridesMap(rawDoc?.overrides);

	return new SponsorsConfig({
		featured_threshold: parseIntOpt(opts.featuredThreshold, "featured-threshold", rawDoc?.featured_threshold, FEATURED_THRESHOLD),
		active_window_days: parseIntOpt(opts.activeWindowDays, "active-window-days", rawDoc?.active_window_days, ACTIVE_WINDOW_DAYS),
		kofi_tiers: mergeKofiTiers(rawDoc?.kofi_tiers),
		allowed_hosts: expandAllowedHosts([
			...(Array.isArray(rawDoc?.allowed_hosts) ? rawDoc.allowed_hosts : []),
			...(envHosts ? envHosts.split(",") : []),
		]),
		exclude: [
			...(Array.isArray(rawDoc?.exclude) ? rawDoc.exclude : []),
			...(envExclude ? envExclude.split(",") : []),
			...(Array.isArray(opts.exclude) ? opts.exclude : []),
		],
		overrides,
		tiers: Array.isArray(rawDoc?.tiers) ? rawDoc.tiers : null,
		include_past: parseBoolOpt(opts.includePast, "include-past", rawDoc?.include_past, false),
		split_themes: parseBoolOpt(opts.splitThemes, "split-themes", rawDoc?.split_themes, true),
		tier_label_align: opts.tierLabelAlign || cleanStr(envOrInput("tier-label-align")) || rawDoc?.tier_label_align,
		max_width: parseIntOpt(opts.maxWidth, "max-width", rawDoc?.max_width, null),
		max_svg_bytes: parseIntOpt(opts.maxSvgBytes, "max-svg-bytes", rawDoc?.max_svg_bytes, DEFAULT_MAX_SVG_BYTES),
	});
}

export function normalizeTierLabelAlign(raw) {
	return cleanStr(raw).toLowerCase() === "left" ? "left" : "center";
}

export function normalizePlatform(raw) {
	const clean = cleanStr(raw, "kofi").toLowerCase();
	if (clean === "ko-fi" || clean === "ko_fi") return "kofi";
	return clean === "open_collective" ? "opencollective" : clean;
}

export function extractGitHubHandle(combined) {
	const text = String(combined || "");
	const urlMatch = text.match(
		/(?:^|[\s(\[:])(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)(?=[/?#\s)\].:;!]|$)/i,
	);
	if (urlMatch && !["sponsors", "orgs", "settings", "topics"].includes(urlMatch[1].toLowerCase())) {
		return urlMatch[1];
	}
	const tagMatch = text.match(
		/(?:^|[\s(\[])(?:github\s*:\s*@?|gh\s*:\s*@?|@)([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\b/i,
	);
	return tagMatch && !EMAIL_DOMAINS_IGNORE.has(tagMatch[1].toLowerCase()) ? tagMatch[1] : "";
}

const GH_HANDLE_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

function cleanGitHubTarget(raw) {
	const text = cleanStr(raw);
	if (!text) return "";
	const extracted = extractGitHubHandle(text);
	if (extracted) return extracted;
	const bare = text.replace(/^@/, "");
	return GH_HANDLE_RE.test(bare) && !["sponsors", "orgs", "settings", "topics"].includes(bare.toLowerCase()) ? bare : "";
}

/** Parses GitHub identity shorthand from a string (`"github:user"`, `"@user"`, URL) or object (`{ github }`). */
export function parseIdentityShorthand(spec) {
	let gh = "";
	if (typeof spec === "string") {
		gh = extractGitHubHandle(cleanStr(spec));
	} else if (spec && typeof spec === "object" && !Array.isArray(spec) && spec.github != null) {
		gh = cleanGitHubTarget(spec.github);
	}
	if (!gh) return null;
	const enc = encodeURIComponent(gh);
	return {
		type: "github",
		handle: gh,
		url: `https://github.com/${enc}`,
		avatar_url: `https://github.com/${enc}.png?size=160`,
	};
}

export function normalizeOverrideEntry(raw) {
	if (typeof raw === "string") {
		const target = parseIdentityShorthand(raw);
		return target ? { github: target.handle } : null;
	}
	if (raw && typeof raw === "object" && !Array.isArray(raw)) return { ...raw };
	return null;
}

export function normalizeOverridesMap(rawMap) {
	const out = {};
	if (!rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) return out;
	for (const [k, v] of Object.entries(rawMap)) {
		const key = cleanStr(k).toLowerCase();
		if (!key) continue;
		const entry = normalizeOverrideEntry(v);
		if (entry) out[key] = entry;
	}
	return out;
}

export function findOverride(config, { login = "", name = "", emailSha256 = "" } = {}) {
	const map = config?.overrides;
	if (!map || typeof map !== "object") return null;
	const hash = cleanStr(emailSha256).toLowerCase().replace(/^sha256:/, "");
	if (SHA256_HEX_RE.test(hash)) {
		const shaKey = `sha256:${hash}`;
		if (Object.hasOwn(map, shaKey)) return map[shaKey];
	}
	for (const candidate of [login, name]) {
		const key = cleanStr(candidate).toLowerCase();
		if (key && Object.hasOwn(map, key)) return map[key];
	}
	return null;
}
