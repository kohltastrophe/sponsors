import { DEFAULT_MAX_SVG_BYTES, FEATURED_THRESHOLD, Sponsor, USER_AGENT } from "./config.mjs";
import { resolveTierGroups } from "./svg-wall.mjs";

const MAX_AVATAR_BYTES = 64 * 1024;
const MAX_AVATAR_REDIRECTS = 3;
const ALLOWED_MIMES = new Set("image/png image/jpeg image/jpg image/webp image/gif image/avif".split(" "));
const STEP_SIZES = Object.freeze([128, 96, 64]);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const isPrivateIpv4 = (a, b) =>
	a === 0 || a === 10 || a === 127 || a >= 224 ||
	(a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
	(a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);

function isBlockedAvatarHost(hostname) {
	const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
	if (!host || /^(?:localhost|.*\.(?:localhost|local|internal))$/.test(host)) return true;
	const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	if (ipv4) {
		const o = ipv4.slice(1).map(Number);
		return o.some((n) => n > 255) || isPrivateIpv4(o[0], o[1]);
	}
	// Only allow public global-unicast IPv6 (2000::/3 excluding 2001:db8::/32 doc and 2002::/16 6to4)
	if (host.includes(":")) {
		return !/^[23][0-9a-f]{3}:/i.test(host) || /^2001:db8:|^2002:/i.test(host);
	}
	return false;
}

const isSafeUrl = (parsed) =>
	parsed.protocol === "https:" && Boolean(parsed.hostname) && !isBlockedAvatarHost(parsed.hostname);

const isGitHubHost = (hostname) => {
	const h = String(hostname || "").toLowerCase();
	return h === "github.com" || h === "githubusercontent.com" || h.endsWith(".githubusercontent.com");
};

const isGitHubUrl = (url) => Boolean(url && URL.canParse(url) && isGitHubHost(new URL(url).hostname));

function hasValidRasterMagic(buf) {
	if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_MAGIC)) return true;
	if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
	if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString("ascii"))) return true;
	if (buf.length >= 12) {
		const h = buf.subarray(0, 12).toString("ascii");
		return (h.startsWith("RIFF") && h.endsWith("WEBP")) || (h.slice(4, 8) === "ftyp" && /^avi[fs]$/.test(h.slice(8, 12)));
	}
	return false;
}

async function readBoundedBody(resp, maxBytes) {
	if (typeof resp.body?.getReader !== "function") {
		const buf = Buffer.from(await resp.arrayBuffer());
		return buf.length > maxBytes ? { buf: null, oversized: true } : { buf, oversized: false };
	}
	const reader = resp.body.getReader();
	const chunks = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value?.byteLength) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel();
				return { buf: null, oversized: true };
			}
			chunks.push(Buffer.from(value));
		}
	} finally {
		reader.releaseLock();
	}
	return { buf: Buffer.concat(chunks, total), oversized: false };
}

async function fetchAvatarResponse(initialUrl, size, fetchImpl) {
	let parsed = new URL(initialUrl);
	if (isGitHubHost(parsed.hostname)) {
		parsed.searchParams.set(parsed.hostname.toLowerCase() === "github.com" ? "size" : "s", String(size));
	}
	for (let hop = 0; hop <= MAX_AVATAR_REDIRECTS; hop++) {
		if (!isSafeUrl(parsed)) return { resp: null, blocked: true };
		const resp = await fetchImpl(parsed.toString(), {
			headers: { "User-Agent": USER_AGENT }, redirect: "manual", signal: AbortSignal.timeout(15000),
		});
		if (resp.status >= 300 && resp.status < 400) {
			const loc = resp.headers?.get?.("location");
			await resp.body?.cancel?.();
			if (!loc || hop === MAX_AVATAR_REDIRECTS) throw new Error(`HTTP ${resp.status}`);
			parsed = new URL(loc, parsed);
			continue;
		}
		if (resp.url && URL.canParse(resp.url) && !isSafeUrl(new URL(resp.url))) return { resp: null, blocked: true };
		return { resp, blocked: false };
	}
	return { resp: null, blocked: true };
}

async function fetchAvatarDetailed(url, size = 128, { fetchImpl = globalThis.fetch, maxAvatarBytes = MAX_AVATAR_BYTES } = {}) {
	const empty = { uri: "", oversized: false };
	if (!url || typeof fetchImpl !== "function" || !URL.canParse(url)) return empty;
	try {
		const { resp, blocked } = await fetchAvatarResponse(url, size, fetchImpl);
		if (blocked || !resp) {
			process.stderr.write(`warning: blocked unsafe avatar URL ${url}\n`);
			return empty;
		}
		if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
		const mime = String(resp.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
		if (!ALLOWED_MIMES.has(mime)) {
			process.stderr.write(`warning: rejected unsupported avatar MIME type for ${url}\n`);
			return empty;
		}
		if (Number(resp.headers.get("content-length") || 0) > maxAvatarBytes) {
			await resp.body?.cancel?.();
			return { uri: "", oversized: true };
		}
		const { buf, oversized } = await readBoundedBody(resp, maxAvatarBytes);
		if (oversized) return { uri: "", oversized: true };
		if (!buf?.length) return empty;
		if (!hasValidRasterMagic(buf)) {
			process.stderr.write(`warning: rejected non-raster payload for avatar ${url}\n`);
			return empty;
		}
		return { uri: `data:${mime};base64,${buf.toString("base64")}`, oversized: false };
	} catch (err) {
		process.stderr.write(`warning: failed to fetch avatar ${url}: ${err}\n`);
		return empty;
	}
}

export async function fetchAvatarDataUri(url, size = 128, opts = {}) {
	return (await fetchAvatarDetailed(url, size, opts)).uri;
}

async function runPool(items, concurrency, fn) {
	const limit = Math.max(1, Math.trunc(Number(concurrency) || 1));
	let cursor = 0;
	const worker = async () => {
		while (cursor < items.length) await fn(items[cursor++]);
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

function cachedFetch(inFlight, url, size, opts) {
	const key = `${url}#${size}`;
	let promise = inFlight.get(key);
	if (!promise) {
		promise = fetchAvatarDetailed(url, size, opts);
		inFlight.set(key, promise);
	}
	return promise;
}

const totalBytes = (list) => list.reduce((sum, s) => sum + (s.avatar_data_uri?.length || 0), 0);

async function enforceSvgByteBudget(results, fetchedSizes, inFlight, opts) {
	const budget = Math.max(0, opts.maxSvgBytes - (8192 + results.length * 420));
	if (totalBytes(results) <= budget) return;

	for (const stepSize of STEP_SIZES) {
		if (totalBytes(results) <= budget) return;
		const toShrink = results
			.map((sponsor, idx) => ({ idx, sponsor }))
			.filter(({ idx, sponsor }) =>
				sponsor.avatar_data_uri && isGitHubUrl(sponsor.avatar_url) && (fetchedSizes.get(idx) ?? 128) > stepSize,
			);
		if (!toShrink.length) continue;
		await runPool(toShrink, opts.concurrency, async ({ idx, sponsor }) => {
			const res = await cachedFetch(inFlight, sponsor.avatar_url, stepSize, opts);
			if (res.uri) {
				fetchedSizes.set(idx, stepSize);
				results[idx] = new Sponsor({ ...sponsor, avatar_data_uri: res.uri });
			}
		});
	}

	let current = totalBytes(results);
	if (current <= budget) return;
	const dropOrder = results
		.map((s, idx) => ({ s, idx }))
		.sort((a, b) => Number(b.s.is_past) - Number(a.s.is_past) || Number(b.s.is_one_time) - Number(a.s.is_one_time) || a.s.monthly_dollars - b.s.monthly_dollars);
	for (const { idx } of dropOrder) {
		if (current <= budget) break;
		const s = results[idx];
		if (!s.avatar_data_uri) continue;
		current -= s.avatar_data_uri.length;
		results[idx] = new Sponsor({ ...s, avatar_data_uri: "" });
	}
}

export async function populateAvatars(
	sponsors,
	{
		featuredThreshold = FEATURED_THRESHOLD, tiers = null, fetchImpl = globalThis.fetch,
		concurrency = 8, maxAvatarBytes = MAX_AVATAR_BYTES, maxSvgBytes = DEFAULT_MAX_SVG_BYTES,
	} = {},
) {
	const results = [...sponsors];
	const sizeBySponsor = new Map();
	for (const g of resolveTierGroups(results, { featuredThreshold, tiers })) {
		const px = g.preset.avatar_size > 64 ? 160 : g.preset.avatar_size >= 54 ? 128 : 96;
		for (const item of g.items) sizeBySponsor.set(item, px);
	}
	const queue = [];
	const fetchedSizes = new Map();
	results.forEach((sponsor, idx) => {
		if (!sponsor.avatar_data_uri && sponsor.avatar_url) {
			const fallback = !sponsor.is_one_time && !sponsor.is_past && sponsor.monthly_dollars >= featuredThreshold ? 128 : 96;
			queue.push({ idx, sponsor, size: sizeBySponsor.get(sponsor) ?? fallback });
		}
	});
	const inFlight = new Map();
	const fetchOpts = { fetchImpl, maxAvatarBytes };
	if (queue.length) {
		await runPool(queue, concurrency, async ({ idx, sponsor, size: target }) => {
			const sizes = isGitHubUrl(sponsor.avatar_url) ? [target, ...STEP_SIZES.filter((s) => s < target)] : [target];
			let finalSize = sizes.at(-1);
			for (const size of sizes) {
				const res = await cachedFetch(inFlight, sponsor.avatar_url, size, fetchOpts);
				finalSize = size;
				if (res.uri) {
					results[idx] = new Sponsor({ ...sponsor, avatar_data_uri: res.uri });
					break;
				}
				if (!res.oversized) break;
			}
			fetchedSizes.set(idx, finalSize);
		});
	}
	if (maxSvgBytes > 0) {
		await enforceSvgByteBudget(results, fetchedSizes, inFlight, { maxSvgBytes, maxAvatarBytes, fetchImpl, concurrency });
	}
	return results;
}
