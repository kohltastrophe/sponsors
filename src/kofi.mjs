import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { populateAvatars } from "./avatars.mjs";
import {
	ALLOWED_SPONSOR_HOSTS, ANONYMOUS_NAMES, CURRENCY_TO_USD, DEFAULT_KOFI_URL,
	extractGitHubHandle, findOverride, KOFI_TEST_EMAIL_SHA256, KOFI_TEST_TRANSACTION_ID,
	KOFI_TIER_PRICES, loadSponsorsConfig, normalizePlatform, parseIdentityShorthand,
	PLATFORMS, Sponsor, SponsorsConfig, USER_AGENT,
} from "./config.mjs";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const formatUtcIso = (dt) => dt.toISOString().replace(/\.\d{3}Z$/, "Z");

export function kofiProfileUrl(kofiHandle = "") {
	const clean = String(kofiHandle || "").trim().replace(/^\/+|\/+$/g, "");
	return /^https?:\/\//.test(clean) ? clean : clean ? `https://ko-fi.com/${clean}` : DEFAULT_KOFI_URL;
}

export function parseIsoDatetime(value) {
	const raw = String(value || "").trim();
	if (!raw) return null;
	const normalized = /^\d{4}-\d{2}-\d{2}$/.test(raw)
		? `${raw}T00:00:00Z`
		: /[zZ]$|[+-]\d{2}:?\d{2}$/.test(raw)
			? raw
			: `${raw}Z`;
	const ms = Date.parse(normalized);
	return Number.isNaN(ms) ? null : new Date(ms);
}

export function resolveRecordExpiresAt(item, windowDays) {
	const explicit = String(item?.expires_at || "").trim();
	if (explicit) return explicit;
	const rawDate = String(item?.date || item?.timestamp || "").trim();
	if (!rawDate) return "";
	const dt = parseIsoDatetime(rawDate);
	if (!dt) return "";
	const rawMs = dt.getTime() + windowDays * 86400000;
	const clamped = Math.max(-8.64e15, Math.min(8.64e15, Number.isFinite(rawMs) ? rawMs : 8.64e15));
	return formatUtcIso(new Date(clamped));
}

export function isExpired(expiresAt, now = null) {
	const dt = parseIsoDatetime(expiresAt);
	return dt ? dt.getTime() <= (now instanceof Date ? now : new Date()).getTime() : false;
}

export function sanitizeSponsorUrl(
	url,
	platform = "kofi",
	login = "",
	{ defaultKofiUrl = DEFAULT_KOFI_URL, allowedHosts = ALLOWED_SPONSOR_HOSTS, allowAnyHttps = false } = {},
) {
	const fallback = platform === PLATFORMS.GITHUB && login
		? `https://github.com/${encodeURIComponent(login)}`
		: defaultKofiUrl;
	const raw = String(url || "").trim();
	if (!raw || !URL.canParse(raw)) return fallback;
	const parsed = new URL(raw);
	if (parsed.protocol !== "https:" || !parsed.hostname) return fallback;
	if (allowAnyHttps) return raw;
	const host = parsed.hostname.toLowerCase();
	const allowed = allowedHosts instanceof Set ? allowedHosts.has(host) : Array.from(allowedHosts || []).includes(host);
	return allowed ? raw : fallback;
}

export function resolveKofiTierDollars(tierName, amount, { kofiTiers = null, currency = "USD" } = {}) {
	const tiers = kofiTiers || KOFI_TIER_PRICES;
	const cleanTier = String(tierName || "").trim().toLowerCase();
	if (cleanTier && Object.hasOwn(tiers, cleanTier)) {
		const mapped = Number(tiers[cleanTier]);
		if (Number.isFinite(mapped)) return Math.max(0, Math.trunc(mapped));
	}
	const match = String(tierName || "").match(/\$\s*(\d+(?:\.\d+)?)/);
	if (match) {
		const parsed = Number(match[1]);
		if (Number.isFinite(parsed) && parsed >= 0) return Math.trunc(parsed);
	}
	const numericAmount = Number(amount ?? 0);
	if (!Number.isFinite(numericAmount) || numericAmount <= 0) return 0;
	const currKey = String(currency || "USD").trim().toUpperCase();
	const rate = Object.hasOwn(CURRENCY_TO_USD, currKey) ? CURRENCY_TO_USD[currKey] : 1.0;
	const usd = numericAmount * rate;
	if (!Number.isFinite(usd) || usd <= 0) return 0;
	return usd >= 0.5 && usd < 1 ? 1 : Math.trunc(Math.round(usd));
}

const recordDollars = (item, kofiTiers) =>
	resolveKofiTierDollars(String(item.tier_name || item.tier || ""), item.monthly_dollars ?? item.amount ?? 0, {
		kofiTiers, currency: item.currency || "USD",
	});

export function parseExtraEntries(raw) {
	const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" && Array.isArray(raw.sponsors) ? raw.sponsors : [];
	return list.filter((item) => item && typeof item === "object" && !Array.isArray(item));
}

export function isAnonymousName(name) {
	const cleaned = String(name || "").trim().toLowerCase();
	return !cleaned || ANONYMOUS_NAMES.has(cleaned);
}

function resolveOverrideName(ov, currentName, fallbackLogin) {
	if (ov.name != null) return String(ov.name).trim();
	return currentName && !isAnonymousName(currentName) ? currentName : fallbackLogin;
}

function applyOverrideToRecord(base, ov, { platform, defaultKofiUrl, allowedHosts }) {
	const urlOpts = { defaultKofiUrl, allowedHosts, allowAnyHttps: true };
	const target = parseIdentityShorthand(ov);
	let { login, name, url, avatar_url } = base;
	let extraFields = null;

	if (target) {
		login = target.handle;
		name = resolveOverrideName(ov, name, target.handle);
		url = ov.url != null ? sanitizeSponsorUrl(String(ov.url), platform, login, urlOpts) : target.url;
		avatar_url = ov.avatar_url != null ? String(ov.avatar_url).trim() : target.avatar_url;
	} else if (login) {
		if (ov.name != null) name = String(ov.name).trim();
		if (ov.url != null) url = sanitizeSponsorUrl(String(ov.url), platform, login, urlOpts);
		if (ov.avatar_url != null) avatar_url = String(ov.avatar_url).trim();
	}

	const ovDollars = ov.monthly_dollars != null ? Number(ov.monthly_dollars) : Number.NaN;
	if (Number.isFinite(ovDollars)) extraFields = { ...(extraFields || {}), monthly_dollars: ovDollars };
	if (ov.is_one_time != null) extraFields = { ...(extraFields || {}), is_one_time: Boolean(ov.is_one_time) };
	return { login, name, url, avatar_url, extraFields };
}

function expandExtraRecord(item, { defaultKofiUrl, cfg, applyOverrides = false, allowAnyHttps = false }) {
	const platform = normalizePlatform(item.platform);
	const shorthand = parseIdentityShorthand(item);
	const urlOpts = { defaultKofiUrl, allowedHosts: cfg.allowed_hosts, allowAnyHttps };
	const login = String(item.login || item.handle || shorthand?.handle || item.name || "").trim();
	const name = String(item.name || login).trim();
	const rawUrl = item.url ? String(item.url) : shorthand?.url || "";
	const base = {
		login,
		name,
		url: sanitizeSponsorUrl(rawUrl, platform, login, urlOpts),
		avatar_url: String(item.avatar_url || shorthand?.avatar_url || "").trim(),
	};
	const ov = applyOverrides ? findOverride(cfg, { login, name, emailSha256: item.email_sha256 || "" }) : null;
	const resolved = ov ? applyOverrideToRecord(base, ov, { platform, defaultKofiUrl, allowedHosts: cfg.allowed_hosts }) : { ...base, extraFields: null };

	return {
		...item,
		...(resolved.extraFields || {}),
		platform,
		login: resolved.login,
		name: resolved.name || resolved.login,
		url: resolved.url,
		...(resolved.avatar_url ? { avatar_url: resolved.avatar_url } : {}),
	};
}

function mergeActiveTie(prev, incoming, { defaultKofiUrl, cfg }) {
	const prevExp = parseIsoDatetime(resolveRecordExpiresAt(prev, cfg.active_window_days));
	const nextExp = parseIsoDatetime(resolveRecordExpiresAt(incoming, cfg.active_window_days));
	// Permanent entry (no expiration) or later expiration wins; preserve richer metadata from both
	const preferIncoming = !nextExp || (prevExp && nextExp.getTime() >= prevExp.getTime());
	const primary = preferIncoming ? incoming : prev;
	const secondary = preferIncoming ? prev : incoming;
	const login = primary.login || secondary.login;
	const pName = String(primary.name || "").trim();
	const sName = String(secondary.name || "").trim();
	const name =
		pName && pName.toLowerCase() !== login.toLowerCase()
			? pName
			: sName && sName.toLowerCase() !== login.toLowerCase()
				? sName
				: pName || sName || login;
	const pUrl = String(primary.url || "").trim();
	const sUrl = String(secondary.url || "").trim();
	const url = pUrl && pUrl !== defaultKofiUrl ? pUrl : sUrl || pUrl;
	const avatar_url = String(primary.avatar_url || secondary.avatar_url || "").trim();
	return {
		...secondary,
		...primary,
		login,
		name,
		url,
		...(avatar_url ? { avatar_url } : {}),
	};
}

export function collectActiveRecords(
	entries,
	{ now = null, defaultKofiUrl = DEFAULT_KOFI_URL, config = null, applyOverrides = false, allowAnyHttps = false } = {},
) {
	const cfg = config || new SponsorsConfig();
	const active = new Map();
	for (const rawItem of entries || []) {
		const expiresAt = resolveRecordExpiresAt(rawItem, cfg.active_window_days);
		if (expiresAt && isExpired(expiresAt, now)) continue;
		const item = expandExtraRecord(rawItem, { defaultKofiUrl, cfg, applyOverrides, allowAnyHttps });
		if (!item.login) continue;
		if (isAnonymousName(item.login) && item.url === defaultKofiUrl) continue;

		const key = `${item.platform}:${item.login.toLowerCase()}`;
		const prev = active.get(key);
		if (prev) {
			const recDiff = Number(!item.is_one_time) - Number(!prev.is_one_time);
			const dolDiff = recordDollars(item, cfg.kofi_tiers) - recordDollars(prev, cfg.kofi_tiers);
			if (recDiff < 0 || (recDiff === 0 && dolDiff < 0)) continue;
			if (recDiff === 0 && dolDiff === 0) {
				active.set(key, mergeActiveTie(prev, item, { defaultKofiUrl, cfg }));
				continue;
			}
		}
		active.set(key, item);
	}
	return active;
}

const sortExtraRecords = (records) =>
	[...records].sort(
		(a, b) =>
			Number(Boolean(a.is_one_time)) - Number(Boolean(b.is_one_time)) ||
			Math.trunc(Number(b.monthly_dollars || 0)) - Math.trunc(Number(a.monthly_dollars || 0)) ||
			String(a.login || "").toLowerCase().localeCompare(String(b.login || "").toLowerCase()),
	);

function hydrateExtraSponsor(item, { cfg, defaultKofiUrl }) {
	const platform = normalizePlatform(item.platform);
	const login = String(item.login || item.handle || item.name || "").trim();
	const name = String(item.name || login).trim();
	const avatar_url = String(item.avatar_url || "").trim();
	const url = sanitizeSponsorUrl(String(item.url || ""), platform, login, {
		defaultKofiUrl, allowedHosts: cfg.allowed_hosts, allowAnyHttps: true,
	});

	return new Sponsor({
		login,
		name,
		avatar_url,
		url,
		monthly_dollars: recordDollars(item, cfg.kofi_tiers),
		is_one_time: Boolean(item.is_one_time),
		avatar_data_uri: String(item.avatar_data_uri || "").trim(),
		platform,
	});
}

export async function loadExtraSponsors(
	extraPath = null,
	extraEnv = null,
	{ extraPaths = null, now = null, defaultKofiUrl = DEFAULT_KOFI_URL, config = null, fetchAvatars = true, fetchImpl = globalThis.fetch } = {},
) {
	const paths = [...new Set([extraPath, ...(extraPaths || [])].filter(Boolean))];
	const cfg = config || loadSponsorsConfig(paths[0] || null);
	const rawEntries = paths.flatMap((p) => (existsSync(p) ? parseExtraEntries(JSON.parse(readFileSync(p, "utf-8"))) : []));
	const envPayload = (extraEnv !== null ? extraEnv : process.env.EXTRA_SPONSORS_JSON || "").trim();
	if (envPayload && envPayload !== "null") rawEntries.push(...parseExtraEntries(JSON.parse(envPayload)));

	const active = collectActiveRecords(rawEntries, { now, defaultKofiUrl, config: cfg, applyOverrides: true, allowAnyHttps: true });
	const sponsors = Array.from(active.values(), (item) => hydrateExtraSponsor(item, { cfg, defaultKofiUrl }));
	return fetchAvatars
		? populateAvatars(sponsors, { featuredThreshold: cfg.featured_threshold, tiers: cfg.tiers, maxSvgBytes: cfg.max_svg_bytes, fetchImpl })
		: sponsors;
}

export async function probeGravatarUrl(emailSha256, { fetchImpl = globalThis.fetch } = {}) {
	const hash = String(emailSha256 || "").trim().toLowerCase();
	if (!/^[0-9a-f]{64}$/.test(hash)) return "";
	const url = `https://www.gravatar.com/avatar/${hash}?s=160&d=404`;
	try {
		const resp = await fetchImpl(url, { method: "HEAD", headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(8000) });
		if (resp.status >= 200 && resp.status < 300) return url;
	} catch (err) {
		if (!(err instanceof TypeError || err?.name === "AbortError" || err?.name === "TimeoutError" || typeof err?.code === "string")) {
			process.stderr.write(`warning: gravatar probe failed: ${err?.message || err}\n`);
		}
	}
	return "";
}

const TAG_PREFIX = "(?:github|gh)\\s*:\\s*@?|@";
const PAREN_TAG_RE = new RegExp(`\\(\\s*(?:${TAG_PREFIX})[A-Za-z0-9_-]+\\s*\\)`, "gi");
const BARE_TAG_RE = new RegExp(`(?:^|[\\s(\\[])(?:${TAG_PREFIX})[A-Za-z0-9_-]+`, "gi");

export function cleanDisplayName(fromName) {
	return String(fromName || "")
		.replace(/https?:\/\/\S+/g, "")
		.replace(PAREN_TAG_RE, "")
		.replace(BARE_TAG_RE, "")
		.replace(/^[\s\-·()[\]]+|[\s\-·()[\]]+$/g, "");
}

function resolveIdentitySource(combined, cleanDisplay, { defaultKofiUrl }) {
	const ghUser = extractGitHubHandle(combined);
	if (ghUser) {
		const useHandle = isAnonymousName(cleanDisplay) || cleanDisplay.toLowerCase() === ghUser.toLowerCase();
		const enc = encodeURIComponent(ghUser);
		return {
			login: ghUser, displayName: useHandle ? ghUser : cleanDisplay,
			avatarUrl: `https://github.com/${enc}.png?size=160`, profileUrl: `https://github.com/${enc}`,
		};
	}
	return isAnonymousName(cleanDisplay) ? null : { login: cleanDisplay, displayName: cleanDisplay, avatarUrl: "", profileUrl: defaultKofiUrl };
}

export async function extractSponsorIdentity(
	fromName,
	message,
	{ email = "", emailSha256 = "", networkLookup = true, defaultKofiUrl = DEFAULT_KOFI_URL, allowedHosts = ALLOWED_SPONSOR_HOSTS, fetchImpl = globalThis.fetch } = {},
) {
	const identity = resolveIdentitySource(`${fromName || ""}\n${message || ""}`, cleanDisplayName(fromName), { defaultKofiUrl });
	if (!identity) return ["", "", "", defaultKofiUrl];
	if (!identity.avatarUrl && networkLookup) {
		const cleanEmail = String(email || "").trim().toLowerCase();
		const digest = String(emailSha256 || "").trim().toLowerCase() || (cleanEmail ? sha256(cleanEmail) : "");
		if (digest) identity.avatarUrl = await probeGravatarUrl(digest, { fetchImpl });
	}
	return [
		identity.login,
		identity.displayName,
		identity.avatarUrl,
		sanitizeSponsorUrl(identity.profileUrl, "kofi", identity.login, { defaultKofiUrl, allowedHosts }),
	];
}

function writeSponsorsDoc(sponsorsPath, sortedRecords) {
	const topLevel = {};
	if (existsSync(sponsorsPath)) {
		const rawDoc = JSON.parse(readFileSync(sponsorsPath, "utf-8"));
		if (rawDoc && typeof rawDoc === "object" && !Array.isArray(rawDoc)) {
			for (const [k, v] of Object.entries(rawDoc)) {
				if (k !== "sponsors") topLevel[k] = v;
			}
		}
	}
	const formatted = `${JSON.stringify({ ...topLevel, sponsors: sortedRecords }, null, 2)}\n`;
	mkdirSync(dirname(sponsorsPath), { recursive: true });
	if (!existsSync(sponsorsPath) || readFileSync(sponsorsPath, "utf-8") !== formatted) {
		writeFileSync(sponsorsPath, formatted, "utf-8");
	}
}

export function pruneExtraSponsorsFile(sponsorsPath, { now = null, defaultKofiUrl = DEFAULT_KOFI_URL, config = null } = {}) {
	if (!sponsorsPath || !existsSync(sponsorsPath)) return [];
	const cfg = config || loadSponsorsConfig(sponsorsPath);
	const activeByKey = collectActiveRecords(parseExtraEntries(JSON.parse(readFileSync(sponsorsPath, "utf-8"))), {
		now, defaultKofiUrl, config: cfg,
	});
	const sorted = sortExtraRecords(activeByKey.values());
	writeSponsorsDoc(sponsorsPath, sorted);
	return sorted;
}

function parseKofiEventFields(payload, kofiTiers) {
	if (payload.is_public === false) {
		process.stderr.write("Skipping non-public Ko-fi event\n");
		return null;
	}
	const txId = String(payload.kofi_transaction_id || "").trim();
	const email = String(payload.email || "").trim().toLowerCase();
	const emailSha256 = String(payload.email_sha256 || "").trim().toLowerCase() || (email ? sha256(email) : "");
	if (txId === KOFI_TEST_TRANSACTION_ID || emailSha256 === KOFI_TEST_EMAIL_SHA256) {
		process.stderr.write("Skipping Ko-fi test webhook payload\n");
		return null;
	}
	const tierName = String(payload.tier_name || "").trim();
	const amount = payload.amount ?? payload.monthly_dollars ?? 0;
	const currency = String(payload.currency || "USD").trim();
	const dollars = resolveKofiTierDollars(tierName, amount, { kofiTiers, currency });
	if (dollars < 1) {
		process.stderr.write(`Skipping Ko-fi event with amount < $1 (${amount} ${currency})\n`);
		return null;
	}
	const isOneTime = !(Boolean(payload.is_subscription_payment) || Boolean(tierName) || String(payload.type || "").trim().toLowerCase() === "subscription");
	return { eventId: txId || String(payload.message_id || "").trim(), emailSha256, tierName, dollars, isOneTime };
}

function mergeKofiAmounts(prev, incoming, kofiTiers) {
	const prevOneTime = Boolean(prev.is_one_time);
	const prevDollars = recordDollars(prev, kofiTiers);
	if (!prevOneTime && incoming.is_one_time) {
		return { monthly_dollars: Math.max(prevDollars, 1), is_one_time: false, tier_name: incoming.tier_name || String(prev.tier_name || "") };
	}
	return {
		monthly_dollars: prevOneTime && incoming.is_one_time ? prevDollars + incoming.monthly_dollars : incoming.monthly_dollars,
		is_one_time: incoming.is_one_time,
		tier_name: incoming.tier_name || "",
	};
}

function mergeKofiRecord(prev, incoming, { expiresDt, defaultKofiUrl, cfg }) {
	const prevLogin = String(prev.login || incoming.login).trim();
	const login = incoming.url === defaultKofiUrl && prevLogin.toLowerCase() !== incoming.login.toLowerCase() ? prevLogin : incoming.login;
	const prevExp = parseIsoDatetime(String(prev.expires_at || ""));
	const mergedExp = prevExp && prevExp.getTime() > expiresDt.getTime() ? prevExp : expiresDt;
	const prevUrl = sanitizeSponsorUrl(String(prev.url || ""), "kofi", login, { defaultKofiUrl, allowedHosts: cfg.allowed_hosts });
	const prevName = String(prev.name || "").trim();
	const keepPrevName = prevName && incoming.name.toLowerCase() === login.toLowerCase() && prevName.toLowerCase() !== login.toLowerCase();
	const { monthly_dollars, is_one_time, tier_name } = mergeKofiAmounts(prev, incoming, cfg.kofi_tiers);
	const avatar_url = incoming.avatar_url || String(prev.avatar_url || "");
	const email_sha256 = incoming.email_sha256 || String(prev.email_sha256 || "").trim().toLowerCase();

	return {
		platform: "kofi", login, name: keepPrevName ? prevName : incoming.name,
		monthly_dollars, is_one_time,
		url: incoming.url === defaultKofiUrl && prevUrl !== defaultKofiUrl ? prevUrl : incoming.url,
		expires_at: formatUtcIso(mergedExp),
		...(tier_name ? { tier_name } : {}),
		...(avatar_url ? { avatar_url } : {}),
		...(email_sha256 ? { email_sha256 } : {}),
	};
}

function findKofiMatch(activeByKey, login, emailSha256) {
	const directKey = `kofi:${login.toLowerCase()}`;
	if (activeByKey.has(directKey)) return [directKey, activeByKey.get(directKey)];
	if (emailSha256) {
		for (const [k, entry] of activeByKey.entries()) {
			if (k.startsWith("kofi:") && String(entry.email_sha256 || "").toLowerCase() === emailSha256) return [k, entry];
		}
	}
	return [directKey, null];
}

function computeExpiresDt(rawTimestamp, refNow, windowDays) {
	const eventDt = parseIsoDatetime(String(rawTimestamp || "")) || refNow;
	const rawMs = Math.max(eventDt.getTime(), refNow.getTime()) + windowDays * 86400000;
	return new Date(Math.max(-8.64e15, Math.min(8.64e15, Number.isFinite(rawMs) ? rawMs : 8.64e15)));
}

async function resolveKofiWebhookIdentity(raw, emailSha256, { cfg, networkLookup, defaultKofiUrl, fetchImpl }) {
	const rawFromName = String(raw.from_name || raw.name || "").trim();
	const cleanedFrom = cleanDisplayName(rawFromName);
	const [login, displayName, avatarUrl, profileUrl] = await extractSponsorIdentity(
		rawFromName,
		String(raw.message || "").trim(),
		{ emailSha256, networkLookup, defaultKofiUrl, allowedHosts: cfg.allowed_hosts, fetchImpl },
	);
	const ov =
		findOverride(cfg, { login, name: cleanedFrom, emailSha256 }) ||
		(rawFromName && rawFromName !== cleanedFrom ? findOverride(cfg, { login: rawFromName, name: rawFromName }) : null);
	if (!ov) return [login, displayName, avatarUrl, profileUrl];

	const res = applyOverrideToRecord(
		{ login, name: displayName, url: profileUrl, avatar_url: avatarUrl },
		ov,
		{ platform: "kofi", defaultKofiUrl, allowedHosts: cfg.allowed_hosts },
	);
	return [res.login, res.name, res.avatar_url, res.url];
}

export async function ingestKofiPayload(
	payload,
	sponsorsPath,
	{ now = null, networkLookup = true, defaultKofiUrl = DEFAULT_KOFI_URL, config = null, fetchImpl = globalThis.fetch } = {},
) {
	if (!payload || typeof payload !== "object") return false;
	const raw = payload.kofi && typeof payload.kofi === "object" ? payload.kofi : payload;
	const cfg = config || loadSponsorsConfig(sponsorsPath);
	const parsed = parseKofiEventFields(raw, cfg.kofi_tiers);
	if (!parsed) return false;

	const [login, displayName, avatarUrl, profileUrl] = await resolveKofiWebhookIdentity(raw, parsed.emailSha256, {
		cfg, networkLookup, defaultKofiUrl, fetchImpl,
	});
	if (!login) {
		process.stderr.write("Skipping anonymous/unidentified Ko-fi event\n");
		return false;
	}

	const refNow = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date();
	const expiresDt = computeExpiresDt(raw.timestamp, refNow, cfg.active_window_days);
	const activeByKey = collectActiveRecords(
		pruneExtraSponsorsFile(sponsorsPath, { now: refNow, defaultKofiUrl, config: cfg }),
		{ now: refNow, defaultKofiUrl, config: cfg },
	);
	const [matchedKey, prev] = findKofiMatch(activeByKey, login, parsed.emailSha256);
	const prevEventIds = Array.isArray(prev?.event_ids) ? prev.event_ids.filter(Boolean).map(String) : [];
	if (parsed.eventId && prevEventIds.includes(parsed.eventId)) {
		process.stderr.write(`Skipping duplicate Ko-fi event (${parsed.eventId})\n`);
		return false;
	}

	let rec = {
		platform: "kofi", login, name: displayName, monthly_dollars: parsed.dollars, is_one_time: parsed.isOneTime,
		url: profileUrl, expires_at: formatUtcIso(expiresDt),
		...(parsed.tierName ? { tier_name: parsed.tierName } : {}),
		...(avatarUrl ? { avatar_url: avatarUrl } : {}),
		...(parsed.emailSha256 ? { email_sha256: parsed.emailSha256 } : {}),
	};
	if (prev) {
		activeByKey.delete(matchedKey);
		rec = mergeKofiRecord(prev, rec, { expiresDt, defaultKofiUrl, cfg });
	}
	const updatedEventIds = [...prevEventIds, ...(parsed.eventId ? [parsed.eventId] : [])].slice(-20);
	if (updatedEventIds.length) rec.event_ids = updatedEventIds;

	activeByKey.set(`kofi:${rec.login.toLowerCase()}`, rec);
	writeSponsorsDoc(sponsorsPath, sortExtraRecords(activeByKey.values()));
	return true;
}
