import {
	DEFAULT_MAX_SVG_BYTES,
	FEATURED_THRESHOLD,
	Sponsor,
	USER_AGENT,
} from "./config.mjs";
import { resolveTierGroups } from "./svg-wall.mjs";

const MAX_AVATAR_BYTES = 64 * 1024;
const MAX_AVATAR_REDIRECTS = 3;
const ALLOWED_AVATAR_MIMES = new Set([
	"image/png",
	"image/jpeg",
	"image/jpg",
	"image/webp",
	"image/gif",
	"image/avif",
]);
const GITHUB_STEP_DOWN_SIZES = Object.freeze([128, 96, 64]);

function isPrivateIpv4Octets(a, b) {
	return (
		a === 0 ||
		a === 10 ||
		a === 127 ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 100 && b >= 64 && b <= 127)
	);
}

function isBlockedAvatarHost(hostname) {
	const host = String(hostname || "")
		.toLowerCase()
		.replace(/^\[|\]$/g, "")
		.replace(/\.+$/, "");
	if (
		!host ||
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host.endsWith(".local") ||
		host.endsWith(".internal")
	) {
		return true;
	}
	const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	if (ipv4) {
		const octets = ipv4.slice(1).map(Number);
		if (octets.some((n) => n > 255)) return true;
		return isPrivateIpv4Octets(octets[0], octets[1]);
	}
	if (host.includes(":")) {
		if (
			host === "::" ||
			host === "::1" ||
			/^f[cd][0-9a-f]{2}:/i.test(host) ||
			/^fe[89ab][0-9a-f]:/i.test(host)
		) {
			return true;
		}
		const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
		if (mappedHex) {
			const hi = Number.parseInt(mappedHex[1], 16);
			return isPrivateIpv4Octets((hi >> 8) & 0xff, hi & 0xff);
		}
		const mappedV4 =
			/^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(host);
		if (mappedV4) {
			return isPrivateIpv4Octets(Number(mappedV4[1]), Number(mappedV4[2]));
		}
	}
	return false;
}

function isSafeAvatarUrl(parsed) {
	return (
		parsed.protocol === "https:" &&
		Boolean(parsed.hostname) &&
		!isBlockedAvatarHost(parsed.hostname)
	);
}

function isGitHubAvatarHost(hostname) {
	const host = String(hostname || "").toLowerCase();
	return (
		host === "githubusercontent.com" ||
		host.endsWith(".githubusercontent.com") ||
		host === "github.com"
	);
}

function isGitHubAvatarUrl(url) {
	if (!url || !URL.canParse(url)) return false;
	return isGitHubAvatarHost(new URL(url).hostname);
}

function resolveAvatarMime(rawHeader) {
	const mime = String(rawHeader || "")
		.split(";")[0]
		.trim()
		.toLowerCase();
	if (!mime || mime === "image/svg+xml" || !ALLOWED_AVATAR_MIMES.has(mime)) {
		return "";
	}
	return mime;
}

function hasValidRasterMagic(buf) {
	if (buf.length >= 8) {
		const isPng =
			buf[0] === 0x89 &&
			buf[1] === 0x50 &&
			buf[2] === 0x4e &&
			buf[3] === 0x47 &&
			buf[4] === 0x0d &&
			buf[5] === 0x0a &&
			buf[6] === 0x1a &&
			buf[7] === 0x0a;
		if (isPng) return true;
	}
	if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
		return true;
	}
	if (buf.length >= 6) {
		const gif = buf.subarray(0, 6).toString("ascii");
		if (gif === "GIF87a" || gif === "GIF89a") return true;
	}
	if (buf.length >= 12) {
		const head4 = buf.subarray(0, 4).toString("ascii");
		const mid4 = buf.subarray(4, 8).toString("ascii");
		const tail4 = buf.subarray(8, 12).toString("ascii");
		if (head4 === "RIFF" && tail4 === "WEBP") return true;
		if (mid4 === "ftyp" && (tail4 === "avif" || tail4 === "avis")) return true;
	}
	return false;
}

async function readBoundedAvatarBody(resp, maxAvatarBytes) {
	if (resp.body && typeof resp.body.getReader === "function") {
		const reader = resp.body.getReader();
		const chunks = [];
		let total = 0;
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				if (!value || value.byteLength === 0) continue;
				total += value.byteLength;
				if (total > maxAvatarBytes) {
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
	const buf = Buffer.from(await resp.arrayBuffer());
	if (buf.length > maxAvatarBytes) {
		return { buf: null, oversized: true };
	}
	return { buf, oversized: false };
}

async function fetchAvatarResponse(initialUrl, size, fetchImpl) {
	let parsed = new URL(initialUrl);
	if (isGitHubAvatarHost(parsed.hostname)) {
		const param =
			parsed.hostname.toLowerCase() === "github.com" ? "size" : "s";
		parsed.searchParams.set(param, String(size));
	}
	for (let hop = 0; hop <= MAX_AVATAR_REDIRECTS; hop++) {
		if (!isSafeAvatarUrl(parsed)) {
			return { resp: null, blocked: true };
		}
		const resp = await fetchImpl(parsed.toString(), {
			headers: { "User-Agent": USER_AGENT },
			redirect: "manual",
			signal: AbortSignal.timeout(15000),
		});
		if (resp.status >= 300 && resp.status < 400) {
			const location = resp.headers?.get?.("location");
			if (resp.body && typeof resp.body.cancel === "function") {
				await resp.body.cancel();
			}
			if (!location || hop === MAX_AVATAR_REDIRECTS) {
				throw new Error(`HTTP ${resp.status}`);
			}
			parsed = new URL(location, parsed);
			continue;
		}
		if (resp.url && URL.canParse(resp.url) && !isSafeAvatarUrl(new URL(resp.url))) {
			return { resp: null, blocked: true };
		}
		return { resp, blocked: false };
	}
	return { resp: null, blocked: true };
}

async function fetchAvatarDetailed(
	url,
	size = 128,
	{ fetchImpl = globalThis.fetch, maxAvatarBytes = MAX_AVATAR_BYTES } = {},
) {
	if (!url || typeof fetchImpl !== "function" || !URL.canParse(url)) {
		return { uri: "", oversized: false };
	}
	try {
		const { resp, blocked } = await fetchAvatarResponse(url, size, fetchImpl);
		if (blocked || !resp) {
			process.stderr.write(`warning: blocked unsafe avatar URL ${url}\n`);
			return { uri: "", oversized: false };
		}
		if (!resp.ok) {
			throw new Error(`HTTP ${resp.status}`);
		}
		const contentType = resolveAvatarMime(resp.headers.get("content-type"));
		if (!contentType) {
			process.stderr.write(
				`warning: rejected unsupported avatar MIME type for ${url}\n`,
			);
			return { uri: "", oversized: false };
		}
		const contentLength = Number(resp.headers.get("content-length") || 0);
		if (contentLength > maxAvatarBytes) {
			if (resp.body && typeof resp.body.cancel === "function") {
				await resp.body.cancel();
			}
			return { uri: "", oversized: true };
		}
		const { buf, oversized } = await readBoundedAvatarBody(
			resp,
			maxAvatarBytes,
		);
		if (oversized) return { uri: "", oversized: true };
		if (!buf || buf.length === 0) return { uri: "", oversized: false };
		if (!hasValidRasterMagic(buf)) {
			process.stderr.write(
				`warning: rejected non-raster payload for avatar ${url}\n`,
			);
			return { uri: "", oversized: false };
		}
		return {
			uri: `data:${contentType};base64,${buf.toString("base64")}`,
			oversized: false,
		};
	} catch (err) {
		process.stderr.write(`warning: failed to fetch avatar ${url}: ${err}\n`);
		return { uri: "", oversized: false };
	}
}

export async function fetchAvatarDataUri(
	url,
	size = 128,
	{ fetchImpl = globalThis.fetch, maxAvatarBytes = MAX_AVATAR_BYTES } = {},
) {
	const res = await fetchAvatarDetailed(url, size, {
		fetchImpl,
		maxAvatarBytes,
	});
	return res.uri;
}

function resolveTargetAvatarPixels(renderedAvatarSize) {
	if (renderedAvatarSize > 64) return 160;
	if (renderedAvatarSize >= 54) return 128;
	return 96;
}

function buildAvatarSizeMap(sponsors, { featuredThreshold, tiers }) {
	const sizes = new Map();
	for (const g of resolveTierGroups(sponsors, { featuredThreshold, tiers })) {
		const targetPx = resolveTargetAvatarPixels(g.preset.avatar_size);
		for (const item of g.items) {
			sizes.set(item, targetPx);
		}
	}
	return sizes;
}

async function runPool(items, concurrency, fn) {
	let cursor = 0;
	async function worker() {
		while (cursor < items.length) {
			const item = items[cursor++];
			await fn(item);
		}
	}
	await Promise.all(
		Array.from({ length: Math.min(concurrency, items.length) }, () => worker()),
	);
}

async function fetchAvatarWithStepDown(
	url,
	targetSize,
	inFlight,
	{ fetchImpl, maxAvatarBytes },
) {
	const sizes = isGitHubAvatarUrl(url)
		? [targetSize, ...GITHUB_STEP_DOWN_SIZES.filter((s) => s < targetSize)]
		: [targetSize];
	for (const size of sizes) {
		const cacheKey = `${url}#${size}`;
		let promise = inFlight.get(cacheKey);
		if (!promise) {
			promise = fetchAvatarDetailed(url, size, { fetchImpl, maxAvatarBytes });
			inFlight.set(cacheKey, promise);
		}
		const res = await promise;
		if (res.uri) return { uri: res.uri, size };
		if (!res.oversized) return { uri: "", size };
	}
	return { uri: "", size: sizes[sizes.length - 1] };
}

function totalAvatarUriBytes(sponsors) {
	let total = 0;
	for (const s of sponsors) {
		total += s.avatar_data_uri ? s.avatar_data_uri.length : 0;
	}
	return total;
}

function dropTailAvatarsToBudget(results, avatarBudget) {
	const priorityOrder = results
		.map((s, idx) => ({ s, idx }))
		.sort((a, b) => {
			const pastDiff = (b.s.is_past ? 1 : 0) - (a.s.is_past ? 1 : 0);
			if (pastDiff !== 0) return pastDiff;
			const otDiff = (b.s.is_one_time ? 1 : 0) - (a.s.is_one_time ? 1 : 0);
			if (otDiff !== 0) return otDiff;
			return a.s.monthly_dollars - b.s.monthly_dollars;
		});

	let currentBytes = totalAvatarUriBytes(results);
	for (const { idx } of priorityOrder) {
		if (currentBytes <= avatarBudget) break;
		const s = results[idx];
		if (!s.avatar_data_uri) continue;
		currentBytes -= s.avatar_data_uri.length;
		results[idx] = new Sponsor({ ...s, avatar_data_uri: "" });
	}
}

async function enforceSvgByteBudget(
	results,
	fetchedSizes,
	inFlight,
	{ maxSvgBytes, maxAvatarBytes, fetchImpl, concurrency },
) {
	const baseOverhead = 8192 + results.length * 420;
	const avatarBudget = Math.max(0, maxSvgBytes - baseOverhead);
	if (totalAvatarUriBytes(results) <= avatarBudget) return;

	for (const stepSize of GITHUB_STEP_DOWN_SIZES) {
		if (totalAvatarUriBytes(results) <= avatarBudget) return;
		const toShrink = [];
		for (let i = 0; i < results.length; i++) {
			const s = results[i];
			const curSize = fetchedSizes.get(i) ?? 128;
			if (
				s.avatar_data_uri &&
				s.avatar_url &&
				isGitHubAvatarUrl(s.avatar_url) &&
				curSize > stepSize
			) {
				toShrink.push({ idx: i, sponsor: s });
			}
		}
		if (toShrink.length === 0) continue;
		await runPool(toShrink, concurrency, async ({ idx, sponsor }) => {
			const cacheKey = `${sponsor.avatar_url}#${stepSize}`;
			let promise = inFlight.get(cacheKey);
			if (!promise) {
				promise = fetchAvatarDetailed(sponsor.avatar_url, stepSize, {
					fetchImpl,
					maxAvatarBytes,
				});
				inFlight.set(cacheKey, promise);
			}
			const res = await promise;
			if (res.uri) {
				fetchedSizes.set(idx, stepSize);
				results[idx] = new Sponsor({ ...sponsor, avatar_data_uri: res.uri });
			}
		});
	}

	if (totalAvatarUriBytes(results) > avatarBudget) {
		dropTailAvatarsToBudget(results, avatarBudget);
	}
}

export async function populateAvatars(
	sponsors,
	{
		featuredThreshold = FEATURED_THRESHOLD,
		tiers = null,
		fetchImpl = globalThis.fetch,
		concurrency = 8,
		maxAvatarBytes = MAX_AVATAR_BYTES,
		maxSvgBytes = DEFAULT_MAX_SVG_BYTES,
	} = {},
) {
	const results = [...sponsors];
	const sizeBySponsor = buildAvatarSizeMap(results, {
		featuredThreshold,
		tiers,
	});
	const queue = [];
	const fetchedSizes = new Map();
	for (let i = 0; i < results.length; i++) {
		const s = results[i];
		if (!s.avatar_data_uri && s.avatar_url) {
			const fallbackSize =
				!s.is_one_time && !s.is_past && s.monthly_dollars >= featuredThreshold
					? 128
					: 96;
			queue.push({
				idx: i,
				sponsor: s,
				size: sizeBySponsor.get(s) ?? fallbackSize,
			});
		}
	}

	const inFlight = new Map();
	if (queue.length > 0) {
		await runPool(queue, concurrency, async (item) => {
			const { uri, size } = await fetchAvatarWithStepDown(
				item.sponsor.avatar_url,
				item.size,
				inFlight,
				{ fetchImpl, maxAvatarBytes },
			);
			fetchedSizes.set(item.idx, size);
			if (uri) {
				results[item.idx] = new Sponsor({
					...item.sponsor,
					avatar_data_uri: uri,
				});
			}
		});
	}

	if (maxSvgBytes > 0) {
		await enforceSvgByteBudget(results, fetchedSizes, inFlight, {
			maxSvgBytes,
			maxAvatarBytes,
			fetchImpl,
			concurrency,
		});
	}
	return results;
}
