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

const GH_MAX_PAGES = 50;
const OC_PAGE_LIMIT = 100;
const OC_MAX_PAGES = 50;

export function buildGraphqlQuery({
	includeOrg = true,
	activeOnly = true,
} = {}) {
	const orgFragment = includeOrg
		? `
          ... on Organization {
            login
            name
            avatarUrl(size: 160)
            url
          }`
		: "";
	const activeArg = activeOnly ? "" : ", activeOnly: false";
	return `
query($login: String!, $cursor: String) {
  repositoryOwner(login: $login) {
    ... on Sponsorable {
      sponsorshipsAsMaintainer(first: 100, after: $cursor, includePrivate: false${activeArg}) {
        totalCount
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          isActive
          tier {
            name
            monthlyPriceInDollars
            isOneTime
          }
          sponsorEntity {
            ... on User {
              login
              name
              avatarUrl(size: 160)
              url
            }${orgFragment}
          }
        }
      }
    }
  }
}
`;
}

export const GRAPHQL_QUERY = buildGraphqlQuery({
	includeOrg: true,
	activeOnly: true,
});
export const GRAPHQL_USER_ONLY_QUERY = buildGraphqlQuery({
	includeOrg: false,
	activeOnly: true,
});

export const OPENCOLLECTIVE_QUERY = `
query($slug: String!, $limit: Int!, $offset: Int!) {
  collective(slug: $slug) {
    members(role: BACKER, limit: $limit, offset: $offset) {
      nodes {
        tier {
          name
          frequency
          amount {
            valueInCents
          }
        }
        totalDonations {
          valueInCents
        }
        account {
          slug
          name
          imageUrl(height: 160)
          website
          socialLinks {
            type
            url
          }
        }
      }
    }
  }
}
`;

export function resolveToken() {
	const candidates = [
		getInput("token"),
		process.env.SPONSORS_TOKEN,
		getInput("push-token"),
		process.env.GITHUB_TOKEN,
		process.env.GH_TOKEN,
		process.env.GITHUB_ACTION_TOKEN,
	];
	for (const raw of candidates) {
		const token = (raw || "").trim();
		if (token) return token;
	}
	try {
		return execFileSync("gh", ["auth", "token"], {
			timeout: 15000,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
	} catch (err) {
		if (
			err?.code === "ENOENT" ||
			err?.code === "ETIMEDOUT" ||
			typeof err?.status === "number"
		) {
			return "";
		}
		throw err;
	}
}

function isInsufficientScopes(errors) {
	if (!Array.isArray(errors)) return false;
	return errors.some(
		(err) =>
			err && typeof err === "object" && err.type === "INSUFFICIENT_SCOPES",
	);
}

async function readGraphqlPayload(resp) {
	if (typeof resp.text !== "function") {
		const parsed = await resp.json();
		return {
			body: parsed && typeof parsed === "object" ? parsed : {},
			rawText: "",
		};
	}
	const rawText = await resp.text();
	if (!rawText) return { body: {}, rawText: "" };
	try {
		const parsed = JSON.parse(rawText);
		return {
			body: parsed && typeof parsed === "object" ? parsed : {},
			rawText,
		};
	} catch (err) {
		if (!resp.ok) {
			throw new Error(`GraphQL HTTP ${resp.status}: ${rawText.slice(0, 200)}`);
		}
		throw err;
	}
}

export async function postGraphql(
	query,
	variables,
	token,
	{ fetchImpl = globalThis.fetch, url = GRAPHQL_URL } = {},
) {
	const headers = {
		"Content-Type": "application/json",
		"User-Agent": USER_AGENT,
	};
	if (token) {
		headers.Authorization = `Bearer ${token}`;
	}
	const resp = await fetchImpl(url, {
		method: "POST",
		headers,
		body: JSON.stringify({ query, variables }),
		signal: AbortSignal.timeout(20000),
	});
	const { body, rawText } = await readGraphqlPayload(resp);
	if (!resp.ok) {
		const errMsg = Array.isArray(body?.errors) ? body.errors[0]?.message : "";
		const msg = body?.message || errMsg || rawText.slice(0, 200);
		throw new Error(`GraphQL HTTP ${resp.status}${msg ? `: ${msg}` : ""}`);
	}
	return body;
}

export async function nodeToSponsor(
	node,
	{
		featuredThreshold = FEATURED_THRESHOLD,
		fetchAvatars = false,
		fetchImpl = globalThis.fetch,
	} = {},
) {
	if (!node || typeof node !== "object") return null;
	const entity = node.sponsorEntity;
	if (!entity || typeof entity !== "object") return null;
	const sponsorLogin = String(entity.login || "").trim();
	if (!sponsorLogin) return null;

	const isPast = node.isActive === false;
	const rawTier = node.tier;
	let monthly = 0;
	let isOneTime = false;
	let tierUnknown = false;

	if (!rawTier || typeof rawTier !== "object") {
		process.stderr.write(
			`warning: GitHub GraphQL returned tier=null for @${sponsorLogin}; configure SPONSORS_TOKEN with read:user scope to read tier pricing\n`,
		);
		monthly = 0;
		isOneTime = true;
		tierUnknown = !isPast;
	} else {
		monthly = Math.trunc(Number(rawTier.monthlyPriceInDollars || 0));
		isOneTime = Boolean(rawTier.isOneTime || false);
	}

	const avatarUrl = String(entity.avatarUrl || "").trim();
	const avatarSize =
		!isOneTime && !isPast && monthly >= featuredThreshold ? 128 : 96;
	const avatarDataUri =
		fetchAvatars && avatarUrl
			? await fetchAvatarDataUri(avatarUrl, avatarSize, { fetchImpl })
			: "";

	return new Sponsor({
		login: sponsorLogin,
		name: String(entity.name || sponsorLogin).trim(),
		avatar_url: avatarUrl,
		url: String(entity.url || `https://github.com/${sponsorLogin}`),
		monthly_dollars: isPast ? -1 : monthly,
		is_one_time: isOneTime,
		avatar_data_uri: avatarDataUri,
		platform: "github",
		tier_unknown: tierUnknown,
		is_past: isPast,
	});
}

async function fetchSponsorsPage(
	cleanLogin,
	cursor,
	state,
	{ token, includePast, postGraphqlImpl, fetchImpl },
) {
	const variables = { login: cleanLogin, cursor };
	let body = await postGraphqlImpl(state.query, variables, token, {
		fetchImpl,
	});
	if (body.errors && state.includeOrg && isInsufficientScopes(body.errors)) {
		state.includeOrg = false;
		state.query = buildGraphqlQuery({
			includeOrg: false,
			activeOnly: !includePast,
		});
		body = await postGraphqlImpl(state.query, variables, token, { fetchImpl });
	}
	if (body.errors) {
		throw new Error(`GitHub GraphQL error: ${JSON.stringify(body.errors)}`);
	}
	const data = body.data;
	const ownerData =
		data && typeof data === "object"
			? data.repositoryOwner || data.user || data.organization
			: null;
	if (!ownerData || typeof ownerData !== "object") {
		throw new Error(`GitHub user or organization '${cleanLogin}' not found.`);
	}
	const conn = ownerData.sponsorshipsAsMaintainer;
	return conn && typeof conn === "object" ? conn : null;
}

export async function fetchSponsors(
	login,
	token,
	{
		featuredThreshold = FEATURED_THRESHOLD,
		includePast = false,
		fetchAvatars = false,
		postGraphqlImpl = postGraphql,
		fetchImpl = globalThis.fetch,
	} = {},
) {
	const cleanLogin = String(login || "").trim();
	if (!cleanLogin) {
		throw new Error(
			"No GitHub username configured. Set `github:` in .github/FUNDING.yml, pass `--login`, or set GITHUB_LOGIN.",
		);
	}
	if (!token) {
		throw new Error(
			"No GitHub token found. Set SPONSORS_TOKEN / GITHUB_TOKEN or sign in with `gh auth login`.",
		);
	}

	const sponsors = [];
	let cursor = null;
	const state = {
		includeOrg: true,
		query: buildGraphqlQuery({ includeOrg: true, activeOnly: !includePast }),
	};

	for (let page = 0; page < GH_MAX_PAGES; page++) {
		const conn = await fetchSponsorsPage(cleanLogin, cursor, state, {
			token,
			includePast,
			postGraphqlImpl,
			fetchImpl,
		});
		if (!conn) break;

		const nodes = (conn.nodes || []).filter(
			(node) => includePast || node?.isActive !== false,
		);
		for (const node of nodes) {
			const sponsor = await nodeToSponsor(node, {
				featuredThreshold,
				fetchAvatars: false,
				fetchImpl,
			});
			if (sponsor) sponsors.push(sponsor);
		}

		const pageInfo = conn.pageInfo;
		const nextCursor = pageInfo?.endCursor ? String(pageInfo.endCursor) : "";
		if (!pageInfo?.hasNextPage || !nextCursor || nextCursor === cursor) break;
		cursor = nextCursor;
	}

	const sorted = sortSponsors(sponsors);
	return fetchAvatars
		? populateAvatars(sorted, { featuredThreshold, fetchImpl })
		: sorted;
}

function resolveOpenCollectiveDollars(node) {
	const freq = String(node?.tier?.frequency || "").toUpperCase();
	const isOneTime = freq !== "MONTHLY" && freq !== "YEARLY";
	const tierCents = Number(node?.tier?.amount?.valueInCents || 0);
	const totalCents = Number(node?.totalDonations?.valueInCents || 0);

	if (!isOneTime && tierCents > 0) {
		const monthly =
			freq === "YEARLY" ? tierCents / 100 / 12 : tierCents / 100;
		return { isOneTime, dollars: Math.max(1, Math.round(monthly)) };
	}

	const fallbackCents =
		!isOneTime && freq === "YEARLY" ? totalCents / 12 : totalCents;
	return { isOneTime, dollars: Math.round(fallbackCents / 100) };
}

function ocNodeToSponsor(node) {
	const account = node?.account;
	if (!account?.slug) return null;
	const { isOneTime, dollars } = resolveOpenCollectiveDollars(node);
	if (dollars < 1) return null;

	const ghSocial = Array.isArray(account.socialLinks)
		? account.socialLinks.find((s) =>
				String(s?.url || "").includes("github.com/"),
			)
		: null;
	const ghHandle = ghSocial ? extractGitHubHandle(ghSocial.url) : "";
	const login = ghHandle || String(account.slug).trim();
	const url = ghHandle
		? `https://github.com/${ghHandle}`
		: `https://opencollective.com/${account.slug}`;
	const avatarUrl = String(account.imageUrl || "").trim();

	return new Sponsor({
		login,
		name: String(account.name || login).trim(),
		avatar_url: avatarUrl,
		url,
		monthly_dollars: dollars,
		is_one_time: isOneTime,
		platform: "opencollective",
	});
}

export async function fetchOpenCollectiveSponsors(
	slug,
	{
		featuredThreshold = FEATURED_THRESHOLD,
		fetchAvatars = false,
		postGraphqlImpl = postGraphql,
		fetchImpl = globalThis.fetch,
	} = {},
) {
	const cleanSlug = String(slug || "").trim();
	if (!cleanSlug) return [];

	const sponsors = [];
	let offset = 0;

	for (let page = 0; page < OC_MAX_PAGES; page++) {
		const body = await postGraphqlImpl(
			OPENCOLLECTIVE_QUERY,
			{ slug: cleanSlug, limit: OC_PAGE_LIMIT, offset },
			"",
			{ fetchImpl, url: OPENCOLLECTIVE_GRAPHQL_URL },
		);
		if (Array.isArray(body?.errors) && body.errors.length > 0) {
			throw new Error(
				`OpenCollective GraphQL error: ${JSON.stringify(body.errors)}`,
			);
		}
		const nodes = body?.data?.collective?.members?.nodes;
		if (!Array.isArray(nodes) || nodes.length === 0) break;

		for (const node of nodes) {
			const sponsor = ocNodeToSponsor(node);
			if (sponsor) sponsors.push(sponsor);
		}
		if (nodes.length < OC_PAGE_LIMIT) break;
		offset += nodes.length;
	}

	const sorted = sortSponsors(sponsors);
	return fetchAvatars
		? populateAvatars(sorted, { featuredThreshold, fetchImpl })
		: sorted;
}
