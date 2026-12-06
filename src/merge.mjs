import { PLATFORMS, Sponsor } from "./config.mjs";
import { sanitizeHttpUrl } from "./svg-shapes.mjs";
import { sortSponsors } from "./svg-wall.mjs";

function parseSponsorUrl(rawUrl) {
	const clean = String(rawUrl || "").trim();
	return clean && URL.canParse(clean) ? new URL(clean) : null;
}

export function hasRecurringSponsors(sponsors) {
	return sponsors.some(
		(s) =>
			!s.is_past &&
			((!s.is_one_time && s.monthly_dollars > 0) || s.tier_unknown),
	);
}

export function canonicalSponsorKey(sponsor) {
	const parsed = parseSponsorUrl(sponsor.url);
	if (parsed) {
		const host = (parsed.hostname || "").toLowerCase();
		const pathParts = parsed.pathname.split("/").filter(Boolean);
		if (
			(host === "github.com" || host === "www.github.com") &&
			pathParts.length > 0
		) {
			return `github:${pathParts[0].toLowerCase()}`;
		}
		if (
			(host === "roblox.com" || host === "www.roblox.com") &&
			pathParts.length >= 2 &&
			pathParts[0].toLowerCase() === "users"
		) {
			return `roblox:${pathParts[1].toLowerCase()}`;
		}
	}
	return `login:${sponsor.login.toLowerCase()}`;
}

function resolveCombinedPricing(existing, incoming) {
	if (existing.is_past !== incoming.is_past) {
		const active = existing.is_past ? incoming : existing;
		return {
			isOneTime: active.is_one_time,
			monthlyDollars: active.monthly_dollars,
			tierUnknown: active.tier_unknown,
			isPast: false,
		};
	}

	const crossPlatform =
		existing.platform.toLowerCase() !== incoming.platform.toLowerCase();
	const combineAmounts = (a, b) => (crossPlatform ? a + b : Math.max(a, b));

	let isOneTime = false;
	let monthlyDollars = 0;
	if (existing.is_one_time === incoming.is_one_time) {
		isOneTime = existing.is_one_time;
		monthlyDollars = combineAmounts(
			existing.monthly_dollars,
			incoming.monthly_dollars,
		);
	} else {
		const recurring = existing.is_one_time ? incoming : existing;
		monthlyDollars = recurring.monthly_dollars;
	}

	const tierUnknown =
		isOneTime &&
		monthlyDollars === 0 &&
		(existing.tier_unknown || incoming.tier_unknown);
	return {
		isOneTime,
		monthlyDollars,
		tierUnknown,
		isPast: existing.is_past && incoming.is_past,
	};
}

function combineSponsorPair(existing, incoming) {
	const pricing = resolveCombinedPricing(existing, incoming);
	const primary =
		existing.platform === PLATFORMS.GITHUB ||
		(incoming.platform !== PLATFORMS.GITHUB && !existing.is_one_time)
			? existing
			: incoming;
	const secondary = primary === existing ? incoming : existing;

	const primaryHasDistinctName =
		primary.name.toLowerCase() !== primary.login.toLowerCase();
	const secondaryHasOnlyLogin =
		secondary.name.toLowerCase() === secondary.login.toLowerCase();
	const name =
		primaryHasDistinctName || secondaryHasOnlyLogin
			? primary.name
			: secondary.name;

	const primaryHost = parseSponsorUrl(primary.url)?.hostname.toLowerCase() || "";
	const primaryIsGenericKofi =
		primaryHost === "ko-fi.com" || primaryHost === "www.ko-fi.com";
	const url =
		primaryIsGenericKofi && secondary.url ? secondary.url : primary.url;

	return new Sponsor({
		login: primary.login,
		name,
		avatar_url: primary.avatar_url || secondary.avatar_url,
		url,
		monthly_dollars: pricing.monthlyDollars,
		is_one_time: pricing.isOneTime,
		avatar_data_uri: primary.avatar_data_uri || secondary.avatar_data_uri,
		platform: primary.platform,
		tier_unknown: pricing.tierUnknown,
		is_past: pricing.isPast,
	});
}

function applySponsorOverridesAndExclusions(sponsor, config) {
	if (!config) return sponsor;
	const loginLower = sponsor.login.toLowerCase();
	const nameLower = sponsor.name.toLowerCase();
	if (config.exclude?.has(loginLower) || config.exclude?.has(nameLower)) {
		return null;
	}
	const override = config.overrides?.[loginLower];
	if (!override || typeof override !== "object") {
		return sponsor;
	}
	return new Sponsor({
		...sponsor,
		name: override.name != null ? String(override.name) : sponsor.name,
		url: override.url != null ? sanitizeHttpUrl(override.url) : sponsor.url,
		avatar_url:
			override.avatar_url != null
				? String(override.avatar_url)
				: sponsor.avatar_url,
		monthly_dollars:
			override.monthly_dollars != null
				? Number(override.monthly_dollars)
				: sponsor.monthly_dollars,
		is_one_time:
			override.is_one_time != null
				? Boolean(override.is_one_time)
				: sponsor.is_one_time,
	});
}

export function mergeSponsors(...args) {
	let options = {};
	let groups = args;
	if (
		args.length > 0 &&
		args[args.length - 1] &&
		!Array.isArray(args[args.length - 1]) &&
		typeof args[args.length - 1] === "object"
	) {
		options = args[args.length - 1];
		groups = args.slice(0, -1);
	}
	const config = options.config || null;
	const merged = new Map();

	for (const group of groups) {
		for (const rawSponsor of group || []) {
			const sponsor = applySponsorOverridesAndExclusions(rawSponsor, config);
			if (!sponsor) continue;
			const key = canonicalSponsorKey(sponsor);
			const existing = merged.get(key);
			merged.set(
				key,
				existing ? combineSponsorPair(existing, sponsor) : sponsor,
			);
		}
	}
	return sortSponsors(Array.from(merged.values()));
}

export function buildDemoSponsors() {
	return [
		new Sponsor({
			login: "ada",
			name: "Ada Lovelace",
			avatar_url: "",
			url: "https://github.com/ada",
			monthly_dollars: 25,
			is_one_time: false,
			platform: "github",
		}),
		new Sponsor({
			login: "grace",
			name: "Grace Hopper",
			avatar_url: "",
			url: "https://ko-fi.com/grace",
			monthly_dollars: 25,
			is_one_time: false,
			platform: "kofi",
		}),
		new Sponsor({
			login: "linus",
			name: "Linus Torvalds",
			avatar_url: "",
			url: "https://github.com/linus",
			monthly_dollars: 5,
			is_one_time: false,
			platform: "github",
		}),
		new Sponsor({
			login: "margaret",
			name: "Margaret Hamilton",
			avatar_url: "",
			url: "https://ko-fi.com/margaret",
			monthly_dollars: 5,
			is_one_time: false,
			platform: "kofi",
		}),
		new Sponsor({
			login: "ken",
			name: "Ken Thompson",
			avatar_url: "",
			url: "https://ko-fi.com/ken",
			monthly_dollars: 1,
			is_one_time: true,
			platform: "kofi",
		}),
	];
}
