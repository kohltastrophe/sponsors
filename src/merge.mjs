import { findOverride, parseIdentityShorthand, PLATFORMS, Sponsor } from "./config.mjs";
import { sanitizeHttpUrl } from "./svg-shapes.mjs";
import { sortSponsors } from "./svg-wall.mjs";

const parseUrl = (raw) => {
	const clean = String(raw || "").trim();
	return clean && URL.canParse(clean) ? new URL(clean) : null;
};

export function hasRecurringSponsors(sponsors) {
	return sponsors.some(
		(s) => !s.is_past && ((!s.is_one_time && s.monthly_dollars > 0) || s.tier_unknown),
	);
}

export function canonicalSponsorKey(sponsor) {
	const parsed = parseUrl(sponsor.url);
	if (parsed) {
		const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
		const parts = parsed.pathname.split("/").filter(Boolean);
		if (host === "github.com" && parts.length > 0) return `github:${parts[0].toLowerCase()}`;
	}
	return `login:${sponsor.login.toLowerCase()}`;
}

function combineBucket(items) {
	const active = items.filter((s) => !s.is_past);
	const effective = active.length ? active : items;
	const recurring = effective.filter((s) => !s.is_one_time);
	const priced = recurring.length ? recurring : effective;
	const is_one_time = recurring.length === 0;

	const maxByPlatform = new Map();
	for (const s of priced) {
		const p = s.platform.toLowerCase();
		const prev = maxByPlatform.get(p);
		maxByPlatform.set(p, prev === undefined ? s.monthly_dollars : Math.max(prev, s.monthly_dollars));
	}
	let monthly_dollars = 0;
	for (const v of maxByPlatform.values()) monthly_dollars += v;

	const primary =
		items.find((s) => s.platform === PLATFORMS.GITHUB) ||
		items.find((s) => !s.is_one_time) ||
		items[0];
	const ordered = [primary, ...items.filter((s) => s !== primary)];
	const distinct = ordered.find((s) => s.name.toLowerCase() !== s.login.toLowerCase());
	const nonGenericUrl = ordered.find(
		(s) => s.url && parseUrl(s.url)?.hostname.toLowerCase().replace(/^www\./, "") !== "ko-fi.com",
	);

	return new Sponsor({
		login: primary.login,
		name: distinct ? distinct.name : primary.name,
		avatar_url: ordered.find((s) => s.avatar_url)?.avatar_url || "",
		url: nonGenericUrl ? nonGenericUrl.url : primary.url,
		monthly_dollars,
		is_one_time,
		avatar_data_uri: ordered.find((s) => s.avatar_data_uri)?.avatar_data_uri || "",
		platform: primary.platform,
		tier_unknown: is_one_time && effective.some((s) => s.tier_unknown),
		is_past: active.length === 0,
	});
}

function isExcluded(sponsor, config) {
	if (!config?.exclude?.size) return false;
	return config.exclude.has(sponsor.login.toLowerCase()) || config.exclude.has(sponsor.name.toLowerCase());
}

function resolvePreMergeOverride(sponsor, config) {
	const ov = findOverride(config, { login: sponsor.login, name: sponsor.name });
	if (!ov || typeof ov !== "object") return { sponsor, preOverride: null };
	const target = parseIdentityShorthand(ov);
	if (!target) return { sponsor, preOverride: null };

	const changed = sponsor.login.toLowerCase() !== target.handle.toLowerCase();
	return {
		sponsor: new Sponsor({
			...sponsor,
			login: target.handle,
			name: ov.name != null ? String(ov.name) : (sponsor.name || target.handle),
			url: ov.url != null ? sanitizeHttpUrl(ov.url) : target.url,
			avatar_url: ov.avatar_url != null ? String(ov.avatar_url) : target.avatar_url,
			avatar_data_uri: changed ? "" : sponsor.avatar_data_uri,
		}),
		preOverride: ov,
	};
}

function applyOverrideObj(sponsor, ov) {
	if (!ov || typeof ov !== "object") return sponsor;
	const ovDollars = ov.monthly_dollars != null ? Number(ov.monthly_dollars) : Number.NaN;
	return new Sponsor({
		...sponsor,
		name: ov.name != null ? String(ov.name) : sponsor.name,
		url: ov.url != null ? sanitizeHttpUrl(ov.url) : sponsor.url,
		avatar_url: ov.avatar_url != null ? String(ov.avatar_url) : sponsor.avatar_url,
		monthly_dollars: Number.isFinite(ovDollars) ? ovDollars : sponsor.monthly_dollars,
		is_one_time: ov.is_one_time != null ? Boolean(ov.is_one_time) : sponsor.is_one_time,
	});
}

function applyOverride(sponsor, config, preOverrides = []) {
	let result = sponsor;
	for (const pre of preOverrides) {
		result = applyOverrideObj(result, pre);
	}
	const loginKey = result.login.toLowerCase();
	if (!config?.overrides || !Object.hasOwn(config.overrides, loginKey)) return result;
	return applyOverrideObj(result, config.overrides[loginKey]);
}

const pushBucket = (map, key, val) => {
	const list = map.get(key);
	if (list) list.push(val);
	else map.set(key, [val]);
};

export function mergeSponsors(...args) {
	const last = args.at(-1);
	const hasOpts = last && typeof last === "object" && !Array.isArray(last);
	const config = hasOpts ? last.config || null : null;
	const groups = hasOpts ? args.slice(0, -1) : args;
	const buckets = new Map();
	const bucketPreOverrides = new Map();

	for (const rawSponsor of groups.flatMap((g) => g || [])) {
		if (isExcluded(rawSponsor, config)) continue;
		const { sponsor, preOverride } = resolvePreMergeOverride(rawSponsor, config);
		if (sponsor !== rawSponsor && isExcluded(sponsor, config)) continue;
		const key = canonicalSponsorKey(sponsor);
		pushBucket(buckets, key, sponsor);
		if (preOverride) pushBucket(bucketPreOverrides, key, preOverride);
	}
	const merged = Array.from(buckets.entries(), ([key, items]) =>
		applyOverride(combineBucket(items), config, bucketPreOverrides.get(key) || []),
	);
	return sortSponsors(merged);
}

const DEMO_ROWS = [
	["ada", "Ada Lovelace", "https://github.com/ada", 25, false, "github"],
	["grace", "Grace Hopper", "https://ko-fi.com/grace", 25, false, "kofi"],
	["linus", "Linus Torvalds", "https://github.com/linus", 5, false, "github"],
	["margaret", "Margaret Hamilton", "https://ko-fi.com/margaret", 5, false, "kofi"],
	["ken", "Ken Thompson", "https://ko-fi.com/ken", 1, true, "kofi"],
];

export function buildDemoSponsors() {
	return DEMO_ROWS.map(
		([login, name, url, monthly_dollars, is_one_time, platform]) =>
			new Sponsor({ login, name, url, monthly_dollars, is_one_time, platform }),
	);
}
