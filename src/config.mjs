import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

export const GRAPHQL_URL = "https://api.github.com/graphql";
export const OPENCOLLECTIVE_GRAPHQL_URL =
	"https://api.opencollective.com/graphql/v2";
export const USER_AGENT = "github-sponsors-svg/1.0";
export const DEFAULT_FUNDING_PATH = ".github/FUNDING.yml";
export const DEFAULT_EXTRA_PATH = ".github/sponsors.json";
export const DEFAULT_KOFI_URL = "https://ko-fi.com";
export const FEATURED_THRESHOLD = 25;
export const ACTIVE_WINDOW_DAYS = 35;
export const DEFAULT_MAX_SVG_BYTES = 3_800_000;

const TIER_LABEL_ALIGNS = Object.freeze({
	CENTER: "center",
	LEFT: "left",
});

export const PLATFORMS = Object.freeze({
	GITHUB: "github",
	KOFI: "kofi",
	OPENCOLLECTIVE: "opencollective",
	POLAR: "polar",
	PATREON: "patreon",
});

export const SVG_THEMES = Object.freeze({
	EXPRESSIVE: "expressive",
	CLASSIC: "classic",
});
export const DEFAULT_THEME = SVG_THEMES.EXPRESSIVE;

export const KOFI_TIER_PRICES = Object.freeze({
	"$1 a month": 1,
	"$5 a month": 5,
	"$25 a month": 25,
	supporter: 1,
	backer: 5,
	featured: 25,
	"featured sponsor": 25,
});

export const CURRENCY_TO_USD = Object.freeze({
	USD: 1.0,
	EUR: 1.08,
	GBP: 1.27,
	CAD: 0.73,
	AUD: 0.66,
	NZD: 0.6,
	CHF: 1.13,
	SGD: 0.74,
	HKD: 0.13,
	SEK: 0.095,
	NOK: 0.092,
	DKK: 0.145,
	PLN: 0.25,
	BRL: 0.18,
	MXN: 0.05,
	TWD: 0.031,
	INR: 0.012,
	JPY: 0.0067,
	KRW: 0.00073,
});

export const TIER_PRESETS = Object.freeze({
	xs: Object.freeze({
		avatar_size: 36,
		cell_w: 64,
		cell_h: 62,
		cols: 10,
		featured: false,
		max_chars: 10,
	}),
	sm: Object.freeze({
		avatar_size: 42,
		cell_w: 72,
		cell_h: 70,
		cols: 9,
		featured: false,
		max_chars: 11,
	}),
	base: Object.freeze({
		avatar_size: 46,
		cell_w: 76,
		cell_h: 74,
		cols: 9,
		featured: false,
		max_chars: 12,
	}),
	md: Object.freeze({
		avatar_size: 54,
		cell_w: 86,
		cell_h: 82,
		cols: 8,
		featured: true,
		max_chars: 13,
	}),
	lg: Object.freeze({
		avatar_size: 64,
		cell_w: 96,
		cell_h: 92,
		cols: 7,
		featured: true,
		max_chars: 14,
	}),
	xl: Object.freeze({
		avatar_size: 76,
		cell_w: 112,
		cell_h: 106,
		cols: 6,
		featured: true,
		max_chars: 16,
	}),
});

export const EMAIL_DOMAINS_IGNORE = new Set([
	"gmail",
	"googlemail",
	"yahoo",
	"outlook",
	"hotmail",
	"icloud",
	"proton",
	"protonmail",
	"aol",
	"live",
	"msn",
	"kofi",
	"ko-fi",
]);

export const ANONYMOUS_NAMES = new Set([
	"anonymous",
	"someone",
	"supporter",
	"a supporter",
	"anon",
	"unknown",
	"private",
	"n/a",
	"none",
]);

export const ALLOWED_SPONSOR_HOSTS = new Set([
	"github.com",
	"www.github.com",
	"roblox.com",
	"www.roblox.com",
	"ko-fi.com",
	"www.ko-fi.com",
	"opencollective.com",
	"www.opencollective.com",
]);

export const KOFI_TEST_TRANSACTION_ID = "00000000-1111-2222-3333-444444444444";
export const KOFI_TEST_EMAIL = "jo.example@example.com";
export const KOFI_TEST_EMAIL_SHA256 = createHash("sha256")
	.update(KOFI_TEST_EMAIL)
	.digest("hex");

/** Reads a GitHub Action input from `INPUT_FOO-BAR` (`node24`) or `INPUT_FOO_BAR`. */
export function getInput(name) {
	const upper = name.toUpperCase();
	const hyphenVal = process.env[`INPUT_${upper}`];
	if (typeof hyphenVal === "string" && hyphenVal.trim() !== "") {
		return hyphenVal.trim();
	}
	const underscoreVal = process.env[`INPUT_${upper.replaceAll("-", "_")}`];
	if (typeof underscoreVal === "string") {
		return underscoreVal.trim();
	}
	return typeof hyphenVal === "string" ? hyphenVal.trim() : "";
}

export class Sponsor {
	constructor({
		login,
		name,
		avatar_url = "",
		url = "",
		monthly_dollars = 0,
		is_one_time = false,
		avatar_data_uri = "",
		platform = "github",
		tier_unknown = false,
		is_past = false,
	}) {
		this.login = String(login || "").trim();
		this.name = String(name || this.login).trim();
		this.avatar_url = String(avatar_url || "").trim();
		this.url = String(url || "").trim();
		this.monthly_dollars = Number(monthly_dollars || 0);
		this.is_one_time = Boolean(is_one_time);
		this.avatar_data_uri = String(avatar_data_uri || "").trim();
		this.platform = String(platform || "github").trim();
		this.tier_unknown = Boolean(tier_unknown);
		this.is_past = Boolean(is_past);
		Object.freeze(this);
	}
}

export class SponsorsConfig {
	constructor({
		featured_threshold = FEATURED_THRESHOLD,
		active_window_days = ACTIVE_WINDOW_DAYS,
		kofi_tiers = { ...KOFI_TIER_PRICES },
		allowed_hosts = new Set(ALLOWED_SPONSOR_HOSTS),
		exclude = new Set(),
		overrides = {},
		tiers = null,
		include_past = false,
		theme = DEFAULT_THEME,
		split_themes = false,
		tier_label_align = TIER_LABEL_ALIGNS.CENTER,
		max_width = null,
		max_svg_bytes = DEFAULT_MAX_SVG_BYTES,
	} = {}) {
		this.featured_threshold = Number(featured_threshold);
		this.active_window_days = Number(active_window_days);
		this.kofi_tiers = { ...kofi_tiers };
		this.allowed_hosts =
			allowed_hosts instanceof Set
				? new Set(allowed_hosts)
				: new Set(allowed_hosts || ALLOWED_SPONSOR_HOSTS);
		this.exclude = new Set(
			Array.from(exclude || [], (x) => String(x).trim().toLowerCase()).filter(
				Boolean,
			),
		);
		this.overrides = { ...(overrides || {}) };
		this.tiers = Array.isArray(tiers) ? tiers : null;
		this.include_past = Boolean(include_past);
		this.theme = normalizeTheme(theme);
		this.split_themes = Boolean(split_themes);
		this.tier_label_align = normalizeTierLabelAlign(tier_label_align);
		const parsedMaxWidth =
			max_width != null ? Math.trunc(Number(max_width)) : Number.NaN;
		this.max_width =
			Number.isFinite(parsedMaxWidth) && parsedMaxWidth >= 1
				? parsedMaxWidth
				: null;
		const parsedMaxSvg =
			max_svg_bytes != null ? Math.trunc(Number(max_svg_bytes)) : Number.NaN;
		this.max_svg_bytes =
			Number.isFinite(parsedMaxSvg) && parsedMaxSvg >= 1
				? parsedMaxSvg
				: DEFAULT_MAX_SVG_BYTES;
		Object.freeze(this);
	}
}

export function expandAllowedHosts(hosts) {
	const merged = new Set(ALLOWED_SPONSOR_HOSTS);
	for (const raw of hosts || []) {
		const host = String(raw || "")
			.trim()
			.toLowerCase()
			.replace(/^https?:\/\//, "")
			.replace(/\/+$/, "");
		if (host) {
			merged.add(host);
			if (!host.startsWith("www.")) {
				merged.add(`www.${host}`);
			}
		}
	}
	return merged;
}

function addNormalizedItems(targetSet, items) {
	for (const item of items || []) {
		const clean = String(item || "")
			.trim()
			.toLowerCase();
		if (clean) targetSet.add(clean);
	}
}

function resolveMergedKofiTiers(rawDoc) {
	const merged = { ...KOFI_TIER_PRICES };
	const sources = [rawDoc?.kofi_tiers];
	const envTiers = (process.env.SPONSORS_KOFI_TIERS || "").trim();
	if (envTiers) sources.push(JSON.parse(envTiers));
	for (const rawTiers of sources) {
		if (!rawTiers || typeof rawTiers !== "object") continue;
		for (const [k, v] of Object.entries(rawTiers)) {
			merged[String(k).trim().toLowerCase()] = Math.trunc(Number(v));
		}
	}
	return merged;
}

function resolveMergedExclusions(rawDoc, exclude) {
	const merged = new Set();
	if (Array.isArray(rawDoc?.exclude)) {
		addNormalizedItems(merged, rawDoc.exclude);
	}
	const envExclude = (
		process.env.SPONSORS_EXCLUDE ||
		getInput("exclude") ||
		""
	).trim();
	if (envExclude) addNormalizedItems(merged, envExclude.split(","));
	if (Array.isArray(exclude)) addNormalizedItems(merged, exclude);
	return merged;
}

function parseBoolOption(explicit, envRaw, docVal) {
	if (explicit != null) return Boolean(explicit);
	const clean = String(envRaw || "")
		.trim()
		.toLowerCase();
	if (clean === "true" || clean === "1") return true;
	if (clean === "false" || clean === "0") return false;
	return Boolean(docVal);
}

function parseIntOption(explicit, envRaw, docVal, fallback) {
	const raw = explicit ?? (String(envRaw || "").trim() || docVal);
	if (raw == null || raw === "") return fallback;
	const num = Number(raw);
	return Number.isFinite(num) ? Math.trunc(num) : fallback;
}

function loadConfigFileFields(configPath) {
	let rawDoc = null;
	if (configPath && existsSync(configPath)) {
		const parsed = JSON.parse(readFileSync(configPath, "utf-8"));
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			rawDoc = parsed;
		}
	}
	const allowedHosts = Array.isArray(rawDoc?.allowed_hosts)
		? expandAllowedHosts(rawDoc.allowed_hosts)
		: new Set(ALLOWED_SPONSOR_HOSTS);
	const envHosts = (process.env.SPONSORS_ALLOWED_HOSTS || "").trim();
	if (envHosts) {
		for (const h of expandAllowedHosts(envHosts.split(","))) {
			allowedHosts.add(h);
		}
	}
	const overrides = {};
	if (rawDoc?.overrides && typeof rawDoc.overrides === "object") {
		for (const [k, v] of Object.entries(rawDoc.overrides)) {
			if (v && typeof v === "object") {
				overrides[String(k).trim().toLowerCase()] = v;
			}
		}
	}
	return { rawDoc, allowedHosts, overrides };
}

export function loadSponsorsConfig(
	configPath = null,
	{
		featuredThreshold = null,
		activeWindowDays = null,
		exclude = null,
		includePast = null,
		theme = null,
		splitThemes = null,
		tierLabelAlign = null,
		maxWidth = null,
		maxSvgBytes = null,
	} = {},
) {
	const { rawDoc, allowedHosts, overrides } = loadConfigFileFields(configPath);
	const envTheme = (process.env.SPONSORS_THEME || getInput("theme")).trim();
	const envAlign = (
		process.env.SPONSORS_TIER_LABEL_ALIGN || getInput("tier-label-align")
	).trim();

	return new SponsorsConfig({
		featured_threshold: parseIntOption(
			featuredThreshold,
			process.env.SPONSORS_FEATURED_THRESHOLD || getInput("featured-threshold"),
			rawDoc?.featured_threshold,
			FEATURED_THRESHOLD,
		),
		active_window_days: parseIntOption(
			activeWindowDays,
			process.env.SPONSORS_ACTIVE_WINDOW_DAYS || getInput("active-window-days"),
			rawDoc?.active_window_days,
			ACTIVE_WINDOW_DAYS,
		),
		kofi_tiers: resolveMergedKofiTiers(rawDoc),
		allowed_hosts: allowedHosts,
		exclude: resolveMergedExclusions(rawDoc, exclude),
		overrides,
		tiers: Array.isArray(rawDoc?.tiers) ? rawDoc.tiers : null,
		include_past: parseBoolOption(
			includePast,
			process.env.SPONSORS_INCLUDE_PAST || getInput("include-past"),
			rawDoc?.include_past,
		),
		theme: normalizeTheme(theme || envTheme || rawDoc?.theme || DEFAULT_THEME),
		split_themes: parseBoolOption(
			splitThemes,
			process.env.SPONSORS_SPLIT_THEMES || getInput("split-themes"),
			rawDoc?.split_themes,
		),
		tier_label_align: normalizeTierLabelAlign(
			tierLabelAlign ||
				envAlign ||
				rawDoc?.tier_label_align ||
				TIER_LABEL_ALIGNS.CENTER,
		),
		max_width: parseIntOption(
			maxWidth,
			process.env.SPONSORS_MAX_WIDTH || getInput("max-width"),
			rawDoc?.max_width,
			null,
		),
		max_svg_bytes: parseIntOption(
			maxSvgBytes,
			process.env.SPONSORS_MAX_SVG_BYTES || getInput("max-svg-bytes"),
			rawDoc?.max_svg_bytes,
			DEFAULT_MAX_SVG_BYTES,
		),
	});
}

export function normalizeTheme(raw) {
	const clean = String(raw || "")
		.trim()
		.toLowerCase();
	if (clean === "classic" || clean === "default" || clean === "primer") {
		return SVG_THEMES.CLASSIC;
	}
	return SVG_THEMES.EXPRESSIVE;
}

export function normalizeTierLabelAlign(raw) {
	const clean = String(raw || "")
		.trim()
		.toLowerCase();
	return clean === TIER_LABEL_ALIGNS.LEFT
		? TIER_LABEL_ALIGNS.LEFT
		: TIER_LABEL_ALIGNS.CENTER;
}

export function normalizePlatform(raw) {
	const clean = String(raw || "kofi")
		.trim()
		.toLowerCase();
	if (clean === "kofi" || clean === "ko-fi" || clean === "ko_fi") {
		return "kofi";
	}
	if (clean === "open_collective" || clean === "opencollective") {
		return "opencollective";
	}
	return clean;
}

export function extractGitHubHandle(combined) {
	const ghUrlMatch = String(combined || "").match(
		/(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)(?=[/?#\s)\].:;!]|$)/i,
	);
	if (
		ghUrlMatch &&
		!["sponsors", "orgs", "settings", "topics"].includes(
			ghUrlMatch[1].toLowerCase(),
		)
	) {
		return ghUrlMatch[1];
	}

	const ghTagMatch = String(combined || "").match(
		/(?:^|[\s(\[])(?:github\s*:\s*@?|gh\s*:\s*@?|@)([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\b/i,
	);
	if (ghTagMatch) {
		const candidate = ghTagMatch[1];
		if (!EMAIL_DOMAINS_IGNORE.has(candidate.toLowerCase())) {
			return candidate;
		}
	}
	return "";
}

