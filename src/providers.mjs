import { execFileSync } from "node:child_process";
import { fetchAvatarDataUri, populateAvatars } from "./avatars.mjs";
import {
	extractGitHubHandle,
	FEATURED_THRESHOLD,
	GRAPHQL_URL,
	getInput,
	OPENCOLLECTIVE_GRAPHQL_URL,
	Sponsor,
	USER_AGENT,
} from "./config.mjs";
import { sortSponsors } from "./svg-wall.mjs";

const MAX_PAGES = 50;
const OC_PAGE_LIMIT = 100;

export function buildGraphqlQuery({ includeOrg = true, activeOnly = true } = {}) {
	const org = includeOrg ? " ... on Organization { login name avatarUrl(size: 160) url }" : "";
	const active = activeOnly ? "" : ", activeOnly: false";
	return `query($login: String!, $cursor: String) { repositoryOwner(login: $login) { ... on Sponsorable { sponsorshipsAsMaintainer(first: 100, after: $cursor, includePrivate: false${active}) { totalCount pageInfo { hasNextPage endCursor } nodes { isActive tier { name monthlyPriceInDollars isOneTime } sponsorEntity { ... on User { login name avatarUrl(size: 160) url }${org} } } } } } }`;
}

export const GRAPHQL_QUERY = buildGraphqlQuery({ includeOrg: true, activeOnly: true });
export const GRAPHQL_USER_ONLY_QUERY = buildGraphqlQuery({ includeOrg: false, activeOnly: true });

export const OPENCOLLECTIVE_QUERY =
	"query($slug: String!, $limit: Int!, $offset: Int!) { collective(slug: $slug) { members(role: BACKER, limit: $limit, offset: $offset) { nodes { tier { name frequency amount { valueInCents } } totalDonations { valueInCents } account { slug name imageUrl(height: 160) website socialLinks { type url } } } } } }";

export function resolveToken() {
	const found = [
		getInput("token"), process.env.SPONSORS_TOKEN, getInput("push-token"),
		process.env.GITHUB_TOKEN, process.env.GH_TOKEN, process.env.GITHUB_ACTION_TOKEN,
	].map((t) => (t || "").trim()).find(Boolean);
	if (found) return found;
	try {
		return execFileSync("gh", ["auth", "token"], {
			timeout: 15000, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"],
		}).trim();
	} catch (err) {
		if (err?.code === "ENOENT" || err?.code === "ETIMEDOUT" || typeof err?.status === "number") return "";
		throw err;
	}
}

async function readGraphqlPayload(resp) {
	if (typeof resp.text !== "function") {
		const parsed = await resp.json();
		return { body: parsed && typeof parsed === "object" ? parsed : {}, rawText: "" };
	}
	const rawText = await resp.text();
	if (!rawText) return { body: {}, rawText: "" };
	try {
		const parsed = JSON.parse(rawText);
		return { body: parsed && typeof parsed === "object" ? parsed : {}, rawText };
	} catch (err) {
		if (!resp.ok) throw new Error(`GraphQL HTTP ${resp.status}: ${rawText.slice(0, 200)}`);
		throw err;
	}
}

export async function postGraphql(query, variables, token, { fetchImpl = globalThis.fetch, url = GRAPHQL_URL } = {}) {
	const resp = await fetchImpl(url, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			"User-Agent": USER_AGENT,
			...(token ? { Authorization: `Bearer ${token}` } : {}),
		},
		body: JSON.stringify({ query, variables }),
		signal: AbortSignal.timeout(20000),
	});
	const { body, rawText } = await readGraphqlPayload(resp);
	if (!resp.ok) {
		const msg = body?.message || (Array.isArray(body?.errors) ? body.errors[0]?.message : "") || rawText.slice(0, 200);
		throw new Error(`GraphQL HTTP ${resp.status}${msg ? `: ${msg}` : ""}`);
	}
	return body;
}

export async function nodeToSponsor(
	node,
	{ featuredThreshold = FEATURED_THRESHOLD, fetchAvatars = false, fetchImpl = globalThis.fetch } = {},
) {
	const entity = node?.sponsorEntity;
	const login = String(entity?.login || "").trim();
	if (!login) return null;

	const isPast = node.isActive === false;
	const hasTier = Boolean(node.tier && typeof node.tier === "object");
	if (!hasTier) {
		process.stderr.write(
			`warning: GitHub GraphQL returned tier=null for @${login}; configure SPONSORS_TOKEN with read:user scope to read tier pricing\n`,
		);
	}
	const monthly = hasTier ? Math.trunc(Number(node.tier.monthlyPriceInDollars || 0)) : 0;
	const isOneTime = hasTier ? Boolean(node.tier.isOneTime) : true;
	const avatarUrl = String(entity.avatarUrl || "").trim();
	const avatarSize = !isOneTime && !isPast && monthly >= featuredThreshold ? 128 : 96;

	return new Sponsor({
		login,
		name: String(entity.name || login).trim(),
		avatar_url: avatarUrl,
		url: String(entity.url || `https://github.com/${login}`),
		monthly_dollars: isPast ? -1 : monthly,
		is_one_time: isOneTime,
		avatar_data_uri: fetchAvatars && avatarUrl ? await fetchAvatarDataUri(avatarUrl, avatarSize, { fetchImpl }) : "",
		platform: "github",
		tier_unknown: !hasTier && !isPast,
		is_past: isPast,
	});
}

const finalizeSponsors = (sponsors, { fetchAvatars, featuredThreshold, fetchImpl }) => {
	const sorted = sortSponsors(sponsors);
	return fetchAvatars ? populateAvatars(sorted, { featuredThreshold, fetchImpl }) : sorted;
};

async function fetchGhPage(login, cursor, state, { token, includePast, postGraphqlImpl, fetchImpl }) {
	let body = await postGraphqlImpl(state.query, { login, cursor }, token, { fetchImpl });
	if (state.includeOrg && Array.isArray(body.errors) && body.errors.some((e) => e?.type === "INSUFFICIENT_SCOPES")) {
		state.includeOrg = false;
		state.query = buildGraphqlQuery({ includeOrg: false, activeOnly: !includePast });
		body = await postGraphqlImpl(state.query, { login, cursor }, token, { fetchImpl });
	}
	if (body.errors) throw new Error(`GitHub GraphQL error: ${JSON.stringify(body.errors)}`);
	const owner = body.data?.repositoryOwner || body.data?.user || body.data?.organization;
	if (!owner || typeof owner !== "object") throw new Error(`GitHub user or organization '${login}' not found.`);
	const conn = owner.sponsorshipsAsMaintainer;
	return conn && typeof conn === "object" ? conn : null;
}

export async function fetchSponsors(
	login,
	token,
	{ featuredThreshold = FEATURED_THRESHOLD, includePast = false, fetchAvatars = false, postGraphqlImpl = postGraphql, fetchImpl = globalThis.fetch } = {},
) {
	const cleanLogin = String(login || "").trim();
	if (!cleanLogin) {
		throw new Error("No GitHub username configured. Set `github:` in .github/FUNDING.yml, pass `--login`, or set GITHUB_LOGIN.");
	}
	if (!token) {
		throw new Error("No GitHub token found. Set SPONSORS_TOKEN / GITHUB_TOKEN or sign in with `gh auth login`.");
	}
	const sponsors = [];
	const state = { includeOrg: true, query: buildGraphqlQuery({ includeOrg: true, activeOnly: !includePast }) };
	let cursor = null;

	for (let page = 0; page < MAX_PAGES; page++) {
		const conn = await fetchGhPage(cleanLogin, cursor, state, { token, includePast, postGraphqlImpl, fetchImpl });
		if (!conn) break;
		for (const node of conn.nodes || []) {
			if (!includePast && node?.isActive === false) continue;
			const sponsor = await nodeToSponsor(node, { featuredThreshold, fetchAvatars: false, fetchImpl });
			if (sponsor) sponsors.push(sponsor);
		}
		const next = conn.pageInfo?.endCursor ? String(conn.pageInfo.endCursor) : "";
		if (!conn.pageInfo?.hasNextPage || !next || next === cursor) break;
		cursor = next;
	}
	return finalizeSponsors(sponsors, { fetchAvatars, featuredThreshold, fetchImpl });
}

function ocNodeToSponsor(node) {
	const account = node?.account;
	if (!account?.slug) return null;
	const freq = String(node?.tier?.frequency || "").toUpperCase();
	const isOneTime = freq !== "MONTHLY" && freq !== "YEARLY";
	const tierCents = Number(node?.tier?.amount?.valueInCents || 0);
	const totalCents = Number(node?.totalDonations?.valueInCents || 0);
	const dollars =
		!isOneTime && tierCents > 0
			? Math.max(1, Math.round(tierCents / 100 / (freq === "YEARLY" ? 12 : 1)))
			: Math.round((!isOneTime && freq === "YEARLY" ? totalCents / 12 : totalCents) / 100);
	if (!Number.isFinite(dollars) || dollars < 1) return null;

	const ghSocial = Array.isArray(account.socialLinks)
		? account.socialLinks.find((s) => String(s?.url || "").includes("github.com/"))
		: null;
	const ghHandle = ghSocial ? extractGitHubHandle(ghSocial.url) : "";
	const login = ghHandle || String(account.slug).trim();

	return new Sponsor({
		login,
		name: String(account.name || login).trim(),
		avatar_url: String(account.imageUrl || "").trim(),
		url: ghHandle ? `https://github.com/${ghHandle}` : `https://opencollective.com/${account.slug}`,
		monthly_dollars: dollars,
		is_one_time: isOneTime,
		platform: "opencollective",
	});
}

export async function fetchOpenCollectiveSponsors(
	slug,
	{ featuredThreshold = FEATURED_THRESHOLD, fetchAvatars = false, postGraphqlImpl = postGraphql, fetchImpl = globalThis.fetch } = {},
) {
	const cleanSlug = String(slug || "").trim();
	if (!cleanSlug) return [];

	const sponsors = [];
	let offset = 0;
	for (let page = 0; page < MAX_PAGES; page++) {
		const body = await postGraphqlImpl(
			OPENCOLLECTIVE_QUERY,
			{ slug: cleanSlug, limit: OC_PAGE_LIMIT, offset },
			"",
			{ fetchImpl, url: OPENCOLLECTIVE_GRAPHQL_URL },
		);
		if (Array.isArray(body?.errors) && body.errors.length > 0) {
			throw new Error(`OpenCollective GraphQL error: ${JSON.stringify(body.errors)}`);
		}
		const nodes = body?.data?.collective?.members?.nodes;
		if (!Array.isArray(nodes) || !nodes.length) break;
		for (const node of nodes) {
			const sponsor = ocNodeToSponsor(node);
			if (sponsor) sponsors.push(sponsor);
		}
		if (nodes.length < OC_PAGE_LIMIT) break;
		offset += nodes.length;
	}
	return finalizeSponsors(sponsors, { fetchAvatars, featuredThreshold, fetchImpl });
}
