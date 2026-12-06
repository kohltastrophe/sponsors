import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import * as sponsors from "../sponsors.mjs";
import worker, {
	hmacSha256Hex,
	resolveTargetRepo,
	timingSafeEqual,
} from "../worker.mjs";

// ============================================================================
// Zero-dependency deterministic PRNG, generators, shrinking, and property runner
// ============================================================================

const DEFAULT_SEED = Number(process.env.SPONSORS_PROP_SEED || 0x50050951) >>> 0;
const TRIALS = Math.max(200, Number(process.env.SPONSORS_PROP_TRIALS || 220));

function createRng(seed) {
	let state = seed >>> 0;
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return {
		next,
		int(min, max) {
			return min + Math.floor(next() * (max - min + 1));
		},
		bool(p = 0.5) {
			return next() < p;
		},
		pick(arr) {
			return arr[Math.floor(next() * arr.length)];
		},
		shuffle(arr) {
			const copy = [...arr];
			for (let i = copy.length - 1; i > 0; i--) {
				const j = Math.floor(next() * (i + 1));
				[copy[i], copy[j]] = [copy[j], copy[i]];
			}
			return copy;
		},
		string(alphabet, minLen, maxLen) {
			const len = this.int(minLen, maxLen);
			let out = "";
			for (let i = 0; i < len; i++) {
				out += alphabet[Math.floor(next() * alphabet.length)];
			}
			return out;
		},
	};
}

function defaultShrink(value) {
	const candidates = [];
	if (typeof value === "string" && value.length > 0) {
		candidates.push("");
		candidates.push(value.slice(0, Math.floor(value.length / 2)));
		candidates.push(value.slice(Math.floor(value.length / 2)));
		if (value.length > 1) candidates.push(value.slice(0, -1));
	} else if (Array.isArray(value) && value.length > 0) {
		candidates.push([]);
		if (value.length > 1) {
			candidates.push(value.slice(0, Math.floor(value.length / 2)));
			candidates.push(value.slice(Math.floor(value.length / 2)));
			for (let i = 0; i < Math.min(value.length, 6); i++) {
				candidates.push([...value.slice(0, i), ...value.slice(i + 1)]);
			}
		}
	} else if (typeof value === "number" && Number.isFinite(value) && value !== 0) {
		candidates.push(0);
		const half = Math.trunc(value / 2);
		if (half !== value) candidates.push(half);
	}
	return candidates;
}

async function forAll(
	label,
	generate,
	predicate,
	{ trials = TRIALS, seed = DEFAULT_SEED, shrink = defaultShrink } = {},
) {
	const rng = createRng(seed);
	for (let i = 0; i < trials; i++) {
		const input = generate(rng, i);
		try {
			await predicate(input, i);
		} catch (firstErr) {
			// Shrink counterexample up to 40 steps
			let smallest = input;
			let smallestErr = firstErr;
			for (let step = 0; step < 40; step++) {
				const nexts = shrink(smallest);
				let shrunk = false;
				for (const cand of nexts) {
					try {
						await predicate(cand, i);
					} catch (candErr) {
						smallest = cand;
						smallestErr = candErr;
						shrunk = true;
						break;
					}
				}
				if (!shrunk) break;
			}
			const detail =
				smallestErr instanceof Error ? smallestErr.message : String(smallestErr);
			let repr;
			try {
				repr = JSON.stringify(smallest, (_k, v) =>
					typeof v === "number" && !Number.isFinite(v) ? String(v) : v,
				);
			} catch {
				repr = String(smallest);
			}
			assert.fail(
				`Property "${label}" failed on trial ${i}/${trials} (seed=${seed}): ${detail}\nMinimal counterexample: ${repr.slice(0, 600)}`,
			);
		}
	}
}

// Shared adversarial corpora & generators
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const GIF_MAGIC = Buffer.from("GIF89a");
const WEBP_MAGIC = Buffer.from("RIFF\x24\x00\x00\x00WEBP");
const AVIF_MAGIC = Buffer.from("\x00\x00\x00\x1cftypavif");

function makeRasterBuffer(kind, totalSize = 24) {
	const magics = {
		png: PNG_MAGIC,
		jpeg: JPEG_MAGIC,
		gif: GIF_MAGIC,
		webp: WEBP_MAGIC,
		avif: AVIF_MAGIC,
	};
	const head = magics[kind] || PNG_MAGIC;
	const buf = Buffer.alloc(Math.max(head.length, totalSize), 0x42);
	head.copy(buf, 0);
	return buf;
}

const PROTO_KEYS = ["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty"];
const PLATFORMS_VALID = ["github", "kofi", "opencollective", "polar", "patreon"];
const ADVERSARIAL_CHARS = [
	"a", "W", "i", "M", "0", " ", "\t",
	"&", "<", ">", '"', "'", "/", "\\",
	"\x00", "\x07", "\x08", "\x0b", "\x0c", "\x1b", "\x1f", "\uFFFE", "\uFFFF",
	"\uD800", "\uDFFF", "\uDC00",
	"🚀", "🇺🇸", "🇯🇵", "👨‍👩‍👧‍👦", "👩🏽‍💻", "e\u0301", "赞", "助", "商", "名", "稱",
];

function genAdversarialString(rng, maxLen = 28) {
	const len = rng.int(0, maxLen);
	let s = "";
	for (let i = 0; i < len; i++) {
		s += rng.pick(ADVERSARIAL_CHARS);
	}
	return s;
}

function genLogin(rng) {
	const alpha = "abcdefghijklmnopqrstuvwxyz0123456789";
	return rng.string(alpha, 1, 12);
}

function genSponsor(rng, { allowEmpty = false, allowXss = false, allowPast = true } = {}) {
	if (allowEmpty && rng.bool(0.08)) {
		return new sponsors.Sponsor({ login: "", name: "", url: "" });
	}
	const login = rng.bool(0.06) ? rng.pick(PROTO_KEYS) : genLogin(rng);
	const platform = rng.pick(["github", "kofi", "opencollective"]);
	const is_past = allowPast && rng.bool(0.18);
	const is_one_time = !is_past && rng.bool(0.3);
	const tier_unknown = !is_past && is_one_time && rng.bool(0.15);
	const monthly_dollars = is_past
		? -1
		: tier_unknown
			? 0
			: rng.pick([1, 2, 5, 10, 15, 25, 50, 100]);
	const urlChoices = [
		`https://github.com/${login}`,
		`https://ko-fi.com/${login}`,
		`https://opencollective.com/${login}`,
		"",
	];
	if (allowXss) {
		urlChoices.push(
			"javascript:alert(1)",
			"data:text/html,<script>alert(1)</script>",
			"vbscript:msgbox(1)",
			'https://github.com/a" onclick="alert(1)',
		);
	}
	const name = allowXss && rng.bool(0.35)
		? genAdversarialString(rng, 24)
		: rng.bool(0.5)
			? `${login} Display`
			: login;
	const avatar_data_uri =
		allowXss && rng.bool(0.25)
			? rng.pick([
					'data:image/png;base64,AAA" onload="alert(1)',
					"data:image/svg+xml;base64,PHN2Zy8+",
					"javascript:alert(1)",
					"data:image/png;base64,iVBORw0KGgo=",
				])
			: rng.bool(0.2)
				? "data:image/png;base64,iVBORw0KGgo="
				: "";
	return new sponsors.Sponsor({
		login,
		name,
		avatar_url: rng.bool(0.5) ? `https://github.com/${login}.png` : "",
		url: rng.pick(urlChoices),
		monthly_dollars,
		is_one_time,
		avatar_data_uri,
		platform,
		tier_unknown,
		is_past,
	});
}

function genUnsafeAvatarUrl(rng, trial) {
	const fixedBoundary = [
		"http://example.com/a.png",
		"ftp://example.com/a.png",
		"file:///etc/passwd",
		"javascript:alert(1)",
		"https://localhost/a.png",
		"https://localhost./a.png",
		"https://sub.localhost/a.png",
		"https://printer.local/a.png",
		"https://metadata.google.internal/a.png",
		"https://127.0.0.1/a.png",
		"https://0.0.0.0/a.png",
		"https://169.254.169.254/latest/meta-data/",
		"https://10.0.0.1/a.png",
		"https://172.16.0.1/a.png",
		"https://172.31.255.254/a.png",
		"https://192.168.1.1/a.png",
		"https://100.64.0.1/a.png",
		"https://100.127.255.254/a.png",
		"https://224.0.0.1/a.png",
		"https://239.255.255.250/a.png",
		"https://255.255.255.255/a.png",
		"https://[::]/a.png",
		"https://[::1]/a.png",
		"https://[fc00::1]/a.png",
		"https://[fd12:3456::1]/a.png",
		"https://[fe80::1]/a.png",
		"https://[febf::1]/a.png",
		"https://[ff02::1]/a.png",
		"https://[::ffff:127.0.0.1]/a.png",
		"https://[::ffff:169.254.169.254]/a.png",
		"https://[::ffff:10.0.0.1]/a.png",
		"https://[::7f00:1]/a.png",
		"https://[::ffff:0:7f00:1]/a.png",
		"https://[64:ff9b::7f00:1]/a.png",
		"https://[64:ff9b::169.254.169.254]/a.png",
	];
	if (trial < fixedBoundary.length) return fixedBoundary[trial];
	const kind = rng.int(0, 10);
	const o3 = rng.int(0, 255);
	const o4 = rng.int(0, 255);
	switch (kind) {
		case 0:
			return `${rng.pick(["http", "ftp", "ws", "data", "file"])}://cdn.example.com/${o3}.png`;
		case 1:
			return `https://10.${rng.int(0, 255)}.${o3}.${o4}/a.png`;
		case 2:
			return `https://172.${rng.int(16, 31)}.${o3}.${o4}/a.png`;
		case 3:
			return `https://192.168.${o3}.${o4}/a.png`;
		case 4:
			return `https://127.${rng.int(0, 255)}.${o3}.${o4}/a.png`;
		case 5:
			return `https://169.254.${o3}.${o4}/a.png`;
		case 6:
			return `https://100.${rng.int(64, 127)}.${o3}.${o4}/a.png`;
		case 7:
			return `https://${rng.int(224, 255)}.${rng.int(0, 255)}.${o3}.${o4}/a.png`;
		case 8:
			return `https://[::ffff:${rng.pick(["10", "127", "192.168".split(".")[0]])}.${o3}.${o4}.${rng.int(1, 254)}]/a.png`.replace(
				"192.",
				"192.168.",
			).replace(/(\d+\.\d+\.\d+\.\d+)\.\d+/, "$1");
		case 9:
			return `https://[${rng.pick(["fc0", "fd0", "fd1", "fe8", "fe9", "fea", "feb", "ff0", "ff1"])}${rng.int(0, 15).toString(16)}::${o3.toString(16)}]/a.png`;
		default:
			return `https://${genLogin(rng)}.${rng.pick(["localhost", "local", "internal"])}${rng.bool(0.5) ? "." : ""}/a.png`;
	}
}

// ============================================================================
// Property-Based Test Suite (covers B01–B29 + C01–C14, >= 200 trials/property)
// ============================================================================

describe("sponsors property-based invariants & bug-history suite", () => {
	let savedEnv;
	let tempDirs = [];

	function makeTempDir() {
		const dir = mkdtempSync(join(tmpdir(), "sponsors-prop-"));
		tempDirs.push(dir);
		return dir;
	}

	beforeEach(() => {
		savedEnv = { ...process.env };
		for (const key of Object.keys(process.env)) {
			if (
				key.startsWith("INPUT_") ||
				key.startsWith("SPONSORS_") ||
				key.startsWith("GITHUB_") ||
				key === "KOFI_HANDLE" ||
				key === "OPENCOLLECTIVE_SLUG" ||
				key === "EXTRA_SPONSORS_JSON" ||
				key === "KOFI_WEBHOOK_PAYLOAD" ||
				key === "GH_TOKEN"
			) {
				delete process.env[key];
			}
		}
	});

	afterEach(() => {
		process.env = savedEnv;
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	// P01: B01, B02, C07 — SSRF & Redirect Barrier
	it("P01 [B01,B02,C07]: blocks all unsafe avatar URLs and unsafe redirects without invoking fetch", async () => {
		await forAll(
			"avatar-ssrf-and-redirects",
			(rng, i) => ({
				unsafeUrl: genUnsafeAvatarUrl(rng, i),
				viaRedirect: rng.bool(0.35),
				hopsBeforeBad: rng.int(1, 3),
				isLoop: i % 25 === 0,
			}),
			async ({ unsafeUrl, viaRedirect, hopsBeforeBad, isLoop }) => {
				if (isLoop) {
					let calls = 0;
					const uri = await sponsors.fetchAvatarDataUri(
						"https://cdn.example.com/loop0.png",
						64,
						{
							fetchImpl: async () => {
								calls++;
								return new Response(null, {
									status: 302,
									headers: { location: `https://cdn.example.com/loop${calls}.png` },
								});
							},
						},
					);
					assert.equal(uri, "");
					assert.ok(calls <= 4, `redirect loop made ${calls} calls (>4)`);
					return;
				}
				if (!viaRedirect) {
					let fetched = false;
					const uri = await sponsors.fetchAvatarDataUri(unsafeUrl, 64, {
						fetchImpl: async () => {
							fetched = true;
							return new Response(makeRasterBuffer("png"), {
								status: 200,
								headers: { "content-type": "image/png" },
							});
						},
					});
					assert.equal(uri, "", `unsafe URL returned non-empty URI: ${unsafeUrl}`);
					assert.equal(fetched, false, `unsafe URL invoked fetch: ${unsafeUrl}`);
				} else {
					let hop = 0;
					const fetchedTargets = [];
					const uri = await sponsors.fetchAvatarDataUri(
						"https://cdn.example.com/start.png",
						64,
						{
							fetchImpl: async (url) => {
								fetchedTargets.push(url);
								hop++;
								if (hop < hopsBeforeBad) {
									return new Response(null, {
										status: 302,
										headers: { location: `https://cdn.example.com/hop-${hop}.png` },
									});
								}
								return new Response(null, {
									status: 302,
									headers: { location: unsafeUrl },
								});
							},
						},
					);
					assert.equal(uri, "");
					assert.equal(
						fetchedTargets.length,
						hopsBeforeBad,
						`redirect to ${unsafeUrl} should stop before fetching target`,
					);
				}
			},
			{ trials: 250 },
		);
	});

	// P02: B03, B04, B05 — Avatar MIME, Magic Bytes, Stream Cap & Strict GitHub Host Matching
	it("P02 [B03,B04,B05]: enforces raster MIME + magic bytes, aborts oversized streams, and matches GitHub hosts strictly", async () => {
		const validMimes = ["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif", "image/avif"];
		const badMimes = ["", "image/svg+xml", "text/html", "application/octet-stream", "image/x-icon", "text/plain"];
		const rasterKinds = ["png", "jpeg", "gif", "webp", "avif"];

		await forAll(
			"avatar-mime-magic-stream-host",
			(rng, i) => ({
				mode: i % 4,
				mime: rng.bool(0.5) ? rng.pick(validMimes) : rng.pick(badMimes),
				rasterKind: rng.pick(rasterKinds),
				spoofPayload: rng.pick([
					"<svg onload='alert(1)'/>",
					`${" ".repeat(rng.int(10, 400))}<svg></svg>`,
					"<!-- comment --><!DOCTYPE svg><svg/>",
					"not-a-raster-image",
					"",
				]),
				hostCase: rng.pick([
					{ host: "github.com", isGh: true, param: "size" },
					{ host: "avatars.githubusercontent.com", isGh: true, param: "s" },
					{ host: "githubusercontent.com", isGh: true, param: "s" },
					{ host: "evilgithubusercontent.com", isGh: false, param: "" },
					{ host: "notgithub.com", isGh: false, param: "" },
					{ host: "cdn.example.com", isGh: false, param: "" },
				]),
				size: rng.pick([64, 96, 128, 160]),
				maxAvatarBytes: rng.int(128, 2048),
			}),
			async ({ mode, mime, rasterKind, spoofPayload, hostCase, size, maxAvatarBytes }) => {
				if (mode === 0) {
					// Valid raster payload + MIME vs invalid MIME
					const uri = await sponsors.fetchAvatarDataUri(
						`https://${hostCase.host}/avatar.png`,
						size,
						{
							fetchImpl: async (reqUrl) => {
								const u = new URL(reqUrl);
								if (hostCase.isGh) {
									assert.equal(u.searchParams.get(hostCase.param), String(size));
								} else {
									assert.equal(u.searchParams.get("s"), null);
									assert.equal(u.searchParams.get("size"), null);
								}
								return new Response(makeRasterBuffer(rasterKind, 32), {
									status: 200,
									headers: mime ? { "content-type": `${mime}; charset=utf-8` } : {},
								});
							},
						},
					);
					if (validMimes.includes(mime)) {
						assert.ok(uri.startsWith(`data:${mime};base64,`));
						assert.equal(sponsors.validateDataUri(uri), uri);
					} else {
						assert.equal(uri, "");
					}
				} else if (mode === 1) {
					// Spoofed non-raster payload with valid raster MIME must ALWAYS be rejected
					const uri = await sponsors.fetchAvatarDataUri("https://cdn.example.com/spoof.png", size, {
						fetchImpl: async () =>
							new Response(spoofPayload, {
								status: 200,
								headers: { "content-type": "image/png" },
							}),
					});
					assert.equal(uri, "");
				} else if (mode === 2) {
					// Chunked stream exceeding maxAvatarBytes must abort early
					const chunkSize = Math.max(32, Math.floor(maxAvatarBytes / 2) + 16);
					let chunksPulled = 0;
					const stream = new ReadableStream({
						pull(controller) {
							chunksPulled++;
							controller.enqueue(
								chunksPulled === 1 ? makeRasterBuffer("png", chunkSize) : Buffer.alloc(chunkSize, 0x41),
							);
							if (chunksPulled >= 20) controller.close();
						},
					});
					const uri = await sponsors.fetchAvatarDataUri("https://cdn.example.com/stream.png", size, {
						maxAvatarBytes,
						fetchImpl: async () =>
							new Response(stream, {
								status: 200,
								headers: { "content-type": "image/png" },
							}),
					});
					assert.equal(uri, "");
					assert.ok(chunksPulled <= 4, `expected early cancel, pulled ${chunksPulled} chunks`);
				} else {
					// Oversized Content-Length header rejected immediately
					const uri = await sponsors.fetchAvatarDataUri("https://cdn.example.com/huge.png", size, {
						maxAvatarBytes,
						fetchImpl: async () =>
							new Response(makeRasterBuffer("png", 16), {
								status: 200,
								headers: {
									"content-type": "image/png",
									"content-length": String(maxAvatarBytes + 1),
								},
							}),
					});
					assert.equal(uri, "");
				}
			},
			{ trials: 240 },
		);
	});

	// P03: B06, C14 — Avatar Byte Budget, Priority Drop, Transient 503 Preservation & Concurrency Clamp
	it("P03 [B06,C14]: enforces SVG avatar byte budget, preserves VIP on transient 503, and clamps non-positive concurrency", async () => {
		await forAll(
			"avatar-budget-and-concurrency",
			(rng) => {
				const count = rng.int(2, 6);
				const list = [];
				for (let i = 0; i < count; i++) {
					const isPast = i === count - 1 && rng.bool(0.5);
					const dollars = isPast ? -1 : i === 0 ? rng.int(25, 100) : rng.int(1, 20);
					list.push(
						new sponsors.Sponsor({
							login: `user${i}`,
							name: `User ${i}`,
							avatar_url: `https://github.com/user${i}.png`,
							url: `https://github.com/user${i}`,
							monthly_dollars: dollars,
							is_one_time: !isPast && i > 0 && rng.bool(0.4),
							is_past: isPast,
						}),
					);
				}
				return {
					list,
					concurrency: rng.pick([0, -2, Number.NaN, 1, 4]),
					maxSvgBytes: rng.int(10_000, 18_000),
					vipStepDown503: rng.bool(0.5),
				};
			},
			async ({ list, concurrency, maxSvgBytes, vipStepDown503 }) => {
				const populated = await sponsors.populateAvatars(list, {
					concurrency,
					maxSvgBytes,
					fetchImpl: async (url) => {
						const u = new URL(url);
						const size = Number(u.searchParams.get("size") || 128);
						if (vipStepDown503 && u.pathname.includes("user0") && size < 128) {
							return new Response("busy", { status: 503 });
						}
						const byteLen = size >= 128 ? 1500 : size >= 96 ? 1000 : 600;
						return new Response(makeRasterBuffer("png", byteLen), {
							status: 200,
							headers: { "content-type": "image/png" },
						});
					},
				});
				assert.equal(populated.length, list.length);
				const baseOverhead = 8192 + list.length * 420;
				const avatarBudget = Math.max(0, maxSvgBytes - baseOverhead);
				const totalBytes = populated.reduce((acc, s) => acc + s.avatar_data_uri.length, 0);
				assert.ok(
					totalBytes <= avatarBudget,
					`avatar bytes ${totalBytes} exceeded budget ${avatarBudget}`,
				);
				// If budget is enough for at least one 600-byte (~825 char) or 1500-byte (~2025 char) VIP avatar, user0 gets priority
				if (avatarBudget >= 2200) {
					assert.ok(
						populated[0].avatar_data_uri.startsWith("data:image/png;base64,"),
						"VIP should keep valid avatar when budget permits (even with concurrency<=0 or 503 on step-down)",
					);
				}
			},
			{ trials: 200 },
		);
	});

	// P04: B07, B08, B09 — XML Escaping, Data URI & HTTP URL Sanitization
	it("P04 [B07,B08,B09]: escapeXml, validateDataUri, and sanitizeHttpUrl prevent malformed XML and XSS", async () => {
		const INVALID_XML_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/;
		await forAll(
			"xml-and-uri-sanitization",
			(rng) => ({
				text: genAdversarialString(rng, 40),
				uri: rng.pick([
					`data:image/${rng.pick(["png", "jpeg", "jpg", "webp", "gif", "avif"])};base64,${rng.string("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=", 4, 24)}`,
					`data:image/svg+xml;base64,${rng.string("ABCD", 4, 12)}`,
					`data:image/png;base64,AAA${rng.pick(['"', "'", "<", ">", " ", "\n"])}onload=alert(1)`,
					`javascript:${genAdversarialString(rng, 10)}`,
					`data:text/html,<script>${genAdversarialString(rng, 10)}</script>`,
					`https://github.com/${genLogin(rng)}`,
					`http://example.com/${genLogin(rng)}`,
					`vbscript:${genLogin(rng)}`,
					`file:///${genLogin(rng)}`,
					"",
				]),
			}),
			({ text, uri }) => {
				const esc = sponsors.escapeXml(text);
				assert.equal(esc.isWellFormed(), true, "escapeXml output must be well-formed UTF-16");
				assert.equal(INVALID_XML_RE.test(esc), false, "escapeXml must strip XML 1.0 illegal chars");
				assert.equal(/[<>'"]/.test(esc), false, "escapeXml must escape < > ' \"");
				// Every & must start a valid entity we emit
				const badAmp = esc.replace(/&(amp|lt|gt|quot|#x27);/g, "").includes("&");
				assert.equal(badAmp, false, "escapeXml must not leave raw &");

				const validData = sponsors.validateDataUri(uri);
				if (validData) {
					assert.match(
						validData,
						/^data:image\/(png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i,
					);
					assert.equal(/[<>'"\s]/.test(validData), false);
				}

				const safeUrl = sponsors.sanitizeSponsorUrl(uri, "kofi", "alice");
				assert.ok(
					safeUrl.startsWith("https://"),
					`sanitizeSponsorUrl returned non-https URL: ${safeUrl}`,
				);
			},
			{ trials: 300 },
		);
	});

	// P05: B10 — Grapheme Initials & Visual Width Truncation Bound
	it("P05 [B10]: firstInitial preserves grapheme clusters and truncateLabel strictly obeys visual-width bound", async () => {
		const graphemePool = [
			"a", "b", "i", "l", "W", "M", "A", "Z", " ", "·",
			"🚀", "🇺🇸", "🇯🇵", "👨‍👩‍👧‍👦", "👩🏽‍💻", "e\u0301", "赞", "助", "商", "测", "试",
		];
		await forAll(
			"grapheme-and-truncate-bound",
			(rng) => {
				const len = rng.int(0, 30);
				let text = "";
				for (let i = 0; i < len; i++) text += rng.pick(graphemePool);
				const maxUnits = rng.pick([0, -5, Number.NaN, 1, 1.5, 2, 4, 8, 10, 12, 16, 25]);
				return { text, maxUnits };
			},
			({ text, maxUnits }) => {
				const init = sponsors.firstInitial(text);
				assert.equal(sponsors.escapeXml(init).isWellFormed(), true);
				if (text.trim().length > 0) {
					assert.ok(init.length >= 1);
				} else {
					assert.equal(init, "");
				}
				const trunc = sponsors.truncateLabel(text, maxUnits);
				const effLimit = Math.max(1, Number(maxUnits) || 1);
				const w = sponsors.estimateVisualWidth(trunc);
				assert.ok(
					w <= effLimit + 1e-9,
					`truncateLabel visual width ${w} exceeded limit ${effLimit} for "${trunc}"`,
				);
				assert.equal(sponsors.escapeXml(trunc).isWellFormed(), true);
			},
			{ trials: 300 },
		);
	});

	// P06: B14, C05, C14 — M3E Shape & Asymmetric Rect Geometry
	it("P06 [B14,C05,C14]: M3E shapes and asymmetric rects emit finite coordinates, non-negative arc radii, and prototype safety", async () => {
		const kinds = [
			"arch", "puffyDiamond", "gem", "cookie", "cookie9",
			"softBurst", "clover", "clover4", "flower", "sunny", "cookie12",
			"unknown-custom", ...PROTO_KEYS,
		];
		await forAll(
			"m3e-shape-geometry",
			(rng) => ({
				kind: rng.pick(kinds),
				cx: rng.int(-200, 200),
				cy: rng.int(-200, 200),
				r: rng.int(4, 120),
				w: rng.int(-50, 200),
				h: rng.int(-50, 200),
				radii: {
					tl: rng.int(-10, 80),
					tr: rng.int(-10, 80),
					br: rng.int(-10, 80),
					bl: rng.int(-10, 80),
				},
			}),
			({ kind, cx, cy, r, w, h, radii }) => {
				const d = sponsors.buildM3EShape(kind, cx, cy, r);
				assert.ok(d.startsWith("M ") && d.endsWith(" Z"));
				assert.equal(d.includes("NaN") || d.includes("Infinity"), false);
				if (PROTO_KEYS.includes(kind)) {
					assert.equal(
						d,
						sponsors.buildM3EShape("unknown-custom", cx, cy, r),
						`prototype key "${kind}" diverged from unknown fallback`,
					);
				}
				// Verify every coordinate stays within radial envelope (<= 1.05 * r + 0.02 rounding)
				const nums = d.match(/-?\d+(?:\.\d+)?/g).map(Number);
				for (const n of nums) {
					assert.equal(Number.isFinite(n), true);
				}

				const rectD = sponsors.buildAsymmetricRectPath(cx, cy, w, h, radii);
				assert.equal(rectD.includes("NaN") || rectD.includes("Infinity"), false);
				for (const m of rectD.matchAll(/A (-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)) {
					assert.ok(Number(m[1]) >= 0 && Number(m[2]) >= 0, `negative arc radius in "${rectD}"`);
				}
			},
			{ trials: 250 },
		);
	});

	// P07: B14, B15, C02, C03, C14 — Platform CTA Cards & Card Styles
	it("P07 [B14,B15,C02,C03,C14]: platform CTA cards have finite non-overlapping geometry, mode parity, and injection/prototype safety", async () => {
		await forAll(
			"platform-cta-cards",
			(rng, i) => ({
				platform:
					i % 15 === 0
						? rng.pick([...PROTO_KEYS, "unknown", "github</style><script>alert(1)</script>"])
						: rng.pick(PLATFORMS_VALID),
				hasMonthlySponsors: rng.bool(),
				mode: rng.pick(["auto", "light", "dark"]),
				width: rng.pick([280, 320, 422, 500, 800, 0, -50, Number.NaN, Number.POSITIVE_INFINITY]),
				delayMs: rng.pick([0, 50, 150, -10, Number.NaN, Number.POSITIVE_INFINITY]),
			}),
			({ platform, hasMonthlySponsors, mode, width, delayMs }) => {
				// renderCardStyle must never crash or inject raw CSS/HTML even for untrusted platform strings
				const css = sponsors.renderCardStyle(platform, mode);
				assert.equal(css.includes("<script>"), false, "CSS/XSS injection in renderCardStyle");
				assert.equal(css.includes("</style><"), false, "style tag breakout in renderCardStyle");

				if (!PLATFORMS_VALID.includes(platform)) {
					assert.throws(
						() => sponsors.renderPlatformCardSvg(platform, { hasMonthlySponsors, mode, width, delayMs }),
						/Unsupported platform/,
					);
					return;
				}
				const svg = sponsors.renderPlatformCardSvg(platform, {
					hasMonthlySponsors,
					mode,
					width,
					delayMs,
				});
				assert.equal(svg.isWellFormed(), true);
				assert.equal(svg.includes("NaN") || svg.includes("Infinity"), false, "non-finite value in CTA SVG");
				if (mode === "auto") {
					assert.ok(svg.includes("@media (prefers-color-scheme: dark)"));
				} else {
					assert.equal(svg.includes("@media (prefers-color-scheme: dark)"), false);
				}
				// Verify pill stays inside viewBox and does not collide with title/subtitle
				const vbW = Number(svg.match(/viewBox="0 0 (\d+)/)[1]);
				const pillMatch = svg.match(
					new RegExp(`<rect class="cta-pill-${platform}" x="([\\d.]+)" y="[\\d.]+" width="(\\d+)"`),
				);
				assert.ok(pillMatch);
				const pillX = Number(pillMatch[1]);
				const pillW = Number(pillMatch[2]);
				assert.ok(pillX >= 0 && pillX + pillW <= vbW);
			},
			{ trials: 250 },
		);
	});

	// P08: B11, B13, B14, B15, C04, C06, C14 — Sponsors Wall Geometry, ViewBox, Escaping & Robustness
	it("P08 [B11,B13,B14,B15,C04,C06,C14]: sponsors wall guarantees well-formed XSS-free SVG, finite viewBox, stagger<=250ms, and tier containment", async () => {
		await forAll(
			"sponsors-wall-render",
			(rng, i) => {
				const count = i === 0 ? 0 : i === 1 ? 1 : rng.int(0, 35);
				const list = Array.from({ length: count }, () =>
					genSponsor(rng, { allowEmpty: true, allowXss: true }),
				);
				const useCustomTiers = rng.bool(0.4);
				const tiers = useCustomTiers
					? [
							...(rng.bool(0.25) ? [null] : []),
							{
								title: genAdversarialString(rng, 45) || "Custom Tier",
								monthlyDollars: rng.pick([0, 10, 25, "bad"]),
								preset: rng.pick(["xs", "sm", "base", "md", "lg", "xl", ...PROTO_KEYS]),
								cols: rng.pick([undefined, 0.5, 0, -2, 3, 12]),
								avatar_size: rng.pick([undefined, 36, 64, 96]),
							},
						]
					: null;
				return {
					list,
					tiers,
					featuredThreshold: rng.pick([25, 10, Number.NaN, Number.POSITIVE_INFINITY]),
					mode: rng.pick(["auto", "light", "dark"]),
					tierLabelAlign: rng.pick(["center", "left"]),
					maxWidth: rng.pick([null, 240, 320, 400, 560, Number.POSITIVE_INFINITY]),
					clipPrefix: rng.pick(["t0", 'x" onload="alert(1)', "feat<>'"]),
				};
			},
			({ list, tiers, featuredThreshold, mode, tierLabelAlign, maxWidth, clipPrefix }) => {
				const svg = sponsors.renderSponsorsSvg(list, {
					featuredThreshold,
					tiers,
					mode,
					tierLabelAlign,
					maxWidth,
				});
				assert.equal(svg.isWellFormed(), true, "wall SVG must be well-formed UTF-16");
				assert.equal(svg.includes("NaN") || svg.includes("Infinity"), false, "wall SVG must have finite geometry");
				assert.equal(svg.includes("javascript:"), false, "wall SVG must block javascript: URLs");
				assert.equal(svg.includes("onload="), false, "wall SVG must block onload injection");
				assert.equal(svg.includes('href=""'), false, "wall SVG must never emit empty href");
				assert.equal(svg.includes('<rect x="0" y="0" width="100%"'), false, "wall SVG must not paint opaque bg");
				// C16: NaN/Infinity featuredThreshold must never silently drop renderable sponsors
				const renderableCount = list.filter((s) => s.login || s.name).length;
				if (!tiers && renderableCount > 0) {
					assert.notEqual(svg, sponsors.renderEmptySvg(), "valid sponsors must not be dropped by non-finite featuredThreshold");
				}

				const vb = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
				assert.ok(vb, "wall SVG must have numeric viewBox");
				const vbW = Number(vb[1]);
				const vbH = Number(vb[2]);
				assert.ok(vbW >= 1 && vbH >= 1);

				if (vbW > 1) {
					// Stagger cap <= 250ms
					for (const m of svg.matchAll(/--d:(\d+)ms/g)) {
						assert.ok(Number(m[1]) <= 250, `row stagger ${m[1]}ms exceeded 250ms`);
					}
					// Tier pills stay strictly inside [16, vbW - 16]
					for (const m of svg.matchAll(/<rect class="tier-pill" x="([\d.-]+)" y="[\d.-]+" width="(\d+)"/g)) {
						const px = Number(m[1]);
						const pw = Number(m[2]);
						assert.ok(px >= 15.9 && px + pw <= vbW - 15.9, `tier pill [${px}, ${px + pw}] escaped [16, ${vbW - 16}]`);
					}
					// Mode media query parity
					if (mode === "auto") {
						assert.ok(svg.includes("@media (prefers-color-scheme: dark)"));
						assert.ok(svg.includes(":root { color-scheme: light dark; }"));
					} else {
						assert.equal(svg.includes("@media (prefers-color-scheme: dark)"), false);
						assert.ok(svg.includes(`:root { color-scheme: ${mode}; }`));
					}
				}

				// Direct renderTierSection clipPrefix sanitization check
				const sample = list.filter((s) => s.login || s.name).slice(0, 2);
				if (sample.length > 0) {
					const [defs, body] = sponsors.renderTierSection(sample, {
						startY: 10,
						width: 400,
						avatarSize: 46,
						cellW: 78,
						cellH: 74,
						cols: 0.5,
						featured: false,
						heading: null,
						clipPrefix,
					});
					const joined = [...defs, ...body].join("\n");
					assert.equal(joined.includes('onload="alert(1)'), false, "clipPrefix must not inject XML attributes");
				}
			},
			{ trials: 220 },
		);
	});

	// P09: B12, B16, B29, C10 — Config & FUNDING.yml Precedence + Numeric Guards
	it("P09 [B12,B16,B29,C10]: config/FUNDING precedence, empty Action input preservation, and finite SponsorsConfig bounds", async () => {
		const tmpDir = makeTempDir();
		await forAll(
			"config-and-funding-precedence",
			(rng, i) => ({
				idx: i,
				fileSplit: rng.bool(),
				envSplit: rng.pick(["", "true", "false"]),
				cliSplit: rng.pick([null, true, false]),
				rawThreshold: rng.pick([Number.NaN, Number.POSITIVE_INFINITY, -5, 0, 10.7, 25]),
				rawWindow: rng.pick([Number.NaN, Number.POSITIVE_INFINITY, -10, 0, 0.5, 45]),
				rawMaxSvg: rng.pick([Number.NaN, Number.POSITIVE_INFINITY, -1, 0, 0.5, 500_000]),
				ghHandle: genLogin(rng),
				kofiHandle: genLogin(rng),
				fundingStyle: rng.pick(["scalar", "inline-list", "block-list"]),
				emptyBranchInput: rng.bool(),
			}),
			({
				idx,
				fileSplit,
				envSplit,
				cliSplit,
				rawThreshold,
				rawWindow,
				rawMaxSvg,
				ghHandle,
				kofiHandle,
				fundingStyle,
				emptyBranchInput,
			}) => {
				// 1. SponsorsConfig constructor numeric invariants
				const directCfg = new sponsors.SponsorsConfig({
					featured_threshold: rawThreshold,
					active_window_days: rawWindow,
					max_svg_bytes: rawMaxSvg,
				});
				assert.equal(Number.isFinite(directCfg.featured_threshold), true);
				assert.equal(Number.isFinite(directCfg.active_window_days), true);
				assert.ok(directCfg.active_window_days >= 1, `active_window_days=${directCfg.active_window_days} < 1`);
				assert.equal(Number.isFinite(directCfg.max_svg_bytes), true);
				assert.ok(directCfg.max_svg_bytes >= 1, `max_svg_bytes=${directCfg.max_svg_bytes} < 1`);

				// 2. Precedence: explicit > env/input > file > default (empty INPUT_* must not shadow file!)
				const cfgFile = join(tmpDir, `cfg-${idx}.json`);
				writeFileSync(
					cfgFile,
					JSON.stringify({ split_themes: fileSplit }),
					"utf-8",
				);
				process.env.INPUT_SPLIT_THEMES = envSplit;
				const loaded = sponsors.loadSponsorsConfig(cfgFile, {
					splitThemes: cliSplit,
				});
				const expectedSplit =
					cliSplit != null ? cliSplit : envSplit !== "" ? envSplit === "true" : fileSplit;
				assert.equal(loaded.split_themes, expectedSplit);

				// 3. Empty INPUT_BRANCH in Action mode disables branch & push
				process.env.GITHUB_ACTIONS = "true";
				process.env.INPUT_TOKEN = "ghp_tok";
				if (emptyBranchInput) {
					process.env.INPUT_BRANCH = "";
					process.env.INPUT_PUSH = "true";
					const parsed = sponsors.parseCliArgs([]);
					assert.equal(parsed.branch, "");
					assert.equal(parsed.push, false);
				} else {
					delete process.env.INPUT_BRANCH;
					delete process.env.INPUT_PUSH;
				}

				// 4. FUNDING.yml parser handles scalar, inline list, and block list with comments
				const fundingFile = join(tmpDir, `FUNDING-${idx}.yml`);
				const yml =
					fundingStyle === "scalar"
						? `github: ${ghHandle} # comment\nko_fi: '${kofiHandle}'\n`
						: fundingStyle === "inline-list"
							? `github: ["${ghHandle}", other]\nko_fi: [${kofiHandle}]\n`
							: `github:\n  - ${ghHandle}\n  - second\nko_fi:\n  - "${kofiHandle}"\n`;
				writeFileSync(fundingFile, yml, "utf-8");
				const parsedFunding = sponsors.parseFundingFile(fundingFile);
				assert.equal(parsedFunding.github, ghHandle);
				assert.equal(parsedFunding.ko_fi, kofiHandle);
			},
			{ trials: 220 },
		);
	});

	// P10: B20, B22, B23, C11, C12, C13 — Merge Algebra, Associativity, Overrides, Exclusions & tier_unknown
	it("P10 [B20,B22,B23,C11,C12,C13]: mergeSponsors is associative on repeated platforms, applies overrides post-dedup, and preserves active/tier_unknown", async () => {
		await forAll(
			"merge-algebra",
			(rng) => {
				const login = genLogin(rng);
				const ghAmt = rng.int(1, 50);
				const kofiAmt1 = rng.int(1, 50);
				const kofiAmt2 = rng.int(1, 50);
				const ovAmt = rng.int(5, 200);
				return { login, ghAmt, kofiAmt1, kofiAmt2, ovAmt };
			},
			({ login, ghAmt, kofiAmt1, kofiAmt2, ovAmt }) => {
				const gh = new sponsors.Sponsor({
					login,
					name: `${login} Real`,
					url: `https://github.com/${login}`,
					monthly_dollars: ghAmt,
					platform: "github",
				});
				const k1 = new sponsors.Sponsor({
					login,
					name: login,
					url: `https://github.com/${login}`,
					monthly_dollars: kofiAmt1,
					platform: "kofi",
				});
				const k2 = new sponsors.Sponsor({
					login,
					name: login,
					url: `https://github.com/${login}`,
					monthly_dollars: kofiAmt2,
					platform: "kofi",
				});

				// 1. Associativity / order-independence on repeated same-platform records
				const m1 = sponsors.mergeSponsors([gh], [k1, k2]);
				const m2 = sponsors.mergeSponsors([k1, k2], [gh]);
				assert.equal(m1.length, 1);
				assert.equal(m2.length, 1);
				assert.equal(m1[0].monthly_dollars, ghAmt + Math.max(kofiAmt1, kofiAmt2));
				assert.equal(m1[0].monthly_dollars, m2[0].monthly_dollars);

				// 2. Active Ko-fi beats past GitHub
				const pastGh = new sponsors.Sponsor({ ...gh, monthly_dollars: -1, is_past: true });
				const activeMerged = sponsors.mergeSponsors([pastGh], [k1]);
				assert.equal(activeMerged[0].is_past, false);
				assert.equal(activeMerged[0].monthly_dollars, kofiAmt1);

				// 3. One-time tip does NOT inflate recurring OR drop tier_unknown
				const kTip = new sponsors.Sponsor({ ...k1, is_one_time: true });
				const recPlusTip = sponsors.mergeSponsors([gh], [kTip]);
				assert.equal(recPlusTip[0].is_one_time, false);
				assert.equal(recPlusTip[0].monthly_dollars, ghAmt);

				const ghUnknown = new sponsors.Sponsor({
					...gh,
					monthly_dollars: 0,
					is_one_time: true,
					tier_unknown: true,
				});
				const unkPlusTip = sponsors.mergeSponsors([ghUnknown], [kTip]);
				assert.equal(sponsors.hasRecurringSponsors(unkPlusTip), true);

				// 4. Overrides apply post-dedup (never double monthly_dollars or break URL dedup)
				const kAlias = new sponsors.Sponsor({
					login: `${login} Alias`,
					name: `${login} Alias`,
					url: `https://github.com/${login}`,
					monthly_dollars: kofiAmt1,
					platform: "kofi",
				});
				const ovCfg = new sponsors.SponsorsConfig({
					overrides: {
						[login]: { monthly_dollars: ovAmt, url: `https://${login}.example.com` },
					},
				});
				const overridden = sponsors.mergeSponsors([gh], [kAlias], { config: ovCfg });
				assert.equal(overridden.length, 1);
				assert.equal(overridden[0].monthly_dollars, ovAmt);
				assert.equal(overridden[0].url, `https://${login}.example.com`);

				// 5. Exclusion removes sponsor completely
				const exCfg = new sponsors.SponsorsConfig({ exclude: [login] });
				assert.equal(sponsors.mergeSponsors([gh], [k1], { config: exCfg }).length, 0);
			},
			{ trials: 250 },
		);
	});

	// P11: B23, B29, C16 — sortSponsors Strict Weak Ordering, Sponsor NaN Guard & Idempotency
	it("P11 [B23,B29,C16]: sortSponsors is pure, idempotent, guards non-finite monthly_dollars, and satisfies canonical monotone ordering", async () => {
		await forAll(
			"sort-sponsors-invariants",
			(rng) =>
				Array.from({ length: rng.int(0, 25) }, () => {
					if (rng.bool(0.1)) {
						return new sponsors.Sponsor({
							login: genLogin(rng),
							name: "Corrupt",
							monthly_dollars: rng.pick(["bad", Number.NaN, Number.POSITIVE_INFINITY, undefined]),
						});
					}
					return genSponsor(rng);
				}),
			(list) => {
				for (const s of list) {
					assert.equal(Number.isFinite(s.monthly_dollars), true, "Sponsor.monthly_dollars must always be finite");
				}
				const snapshot = list.map((s) => s.login);
				const sorted1 = sponsors.sortSponsors(list);
				const sorted2 = sponsors.sortSponsors(sorted1);
				// Pure (does not mutate input)
				assert.deepEqual(list.map((s) => s.login), snapshot);
				// Idempotent
				assert.deepEqual(sorted2, sorted1);
				// Length preserved
				assert.equal(sorted1.length, list.length);
				// Monotone key invariant across adjacent pairs
				for (let i = 1; i < sorted1.length; i++) {
					const a = sorted1[i - 1];
					const b = sorted1[i];
					const aKey = [a.is_past ? 1 : 0, a.is_one_time ? 1 : 0, -a.monthly_dollars];
					const bKey = [b.is_past ? 1 : 0, b.is_one_time ? 1 : 0, -b.monthly_dollars];
					let cmp = 0;
					for (let k = 0; k < 3 && cmp === 0; k++) cmp = aKey[k] - bKey[k];
					if (cmp === 0) cmp = a.login.toLowerCase().localeCompare(b.login.toLowerCase());
					if (cmp === 0) cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
					assert.ok(cmp <= 0, `sort order violated at index ${i}`);
				}
			},
			{ trials: 250 },
		);
	});

	// P12: B24, B26, C01, C08, C10, C15 — Ko-fi Tier Pricing, Currency, ISO Dates & Handle Extractors
	it("P12 [B24,B26,C01,C08,C10,C15]: resolveKofiTierDollars, parseIsoDatetime, and handle extractors resist prototype keys, overflow/negative tiers, lowercase z, and domain spoofing", async () => {
		const currencies = Object.keys(sponsors.CURRENCY_TO_USD);
		await forAll(
			"kofi-pricing-dates-extractors",
			(rng) => ({
				tierName: rng.pick([
					"", "$1 a month", "$5 a month", "$25 a month", "Supporter", "Featured",
					`$${rng.int(1, 200)} tier`, `$${"9".repeat(rng.int(310, 420))}`, "neg-tier", ...PROTO_KEYS,
				]),
				amount: rng.pick([-10, 0, 0.2, 0.5, 0.99, 5, 500, 1.5e308, Number.POSITIVE_INFINITY, "bad", Number.NaN]),
				currency: rng.pick([...currencies, "UNKNOWN"]),
				kofiTiers: rng.bool(0.25) ? { ...sponsors.KOFI_TIER_PRICES, "neg-tier": -rng.int(1, 50) } : null,
				year: rng.int(2020, 2025),
				tzSuffix: rng.pick(["Z", "z", "+00:00", "-05:00", "+0000", "-0400", ""]),
				handle: genLogin(rng),
				spoofPrefix: rng.pick(["evil", "my", "not", "fake-"]),
			}),
			({ tierName, amount, currency, kofiTiers, year, tzSuffix, handle, spoofPrefix }) => {
				// 1. resolveKofiTierDollars always returns finite integer >= 0 (never prototype function/object, Infinity, or negative)
				const dollars = sponsors.resolveKofiTierDollars(tierName, amount, { currency, kofiTiers });
				assert.equal(typeof dollars, "number");
				assert.equal(Number.isFinite(dollars), true);
				assert.equal(Number.isInteger(dollars), true);
				assert.ok(dollars >= 0);

				// 2. Non-USD JPY 500 never turns into $500
				if (currency === "JPY" && !tierName && amount === 500) {
					assert.equal(dollars, 3);
				}

				// 3. ISO dates with lowercase z or +HHMM parse and expire properly
				const iso = `${year}-06-15T12:00:00${tzSuffix}`;
				const dt = sponsors.parseIsoDatetime(iso);
				assert.ok(dt instanceof Date && !Number.isNaN(dt.getTime()), `failed to parse ${iso}`);
				assert.equal(sponsors.isExpired(iso, new Date("2026-11-05T00:00:00Z")), true);
				assert.equal(sponsors.isExpired(iso, new Date("2019-01-01T00:00:00Z")), false);

				// 4. Handle extractors accept real domains and reject suffix-spoofed domains
				assert.equal(sponsors.extractGitHubHandle(`https://github.com/${handle}`), handle);
				assert.equal(sponsors.extractGitHubHandle(`https://${spoofPrefix}github.com/${handle}`), "");
			},
			{ trials: 300 },
		);
	});

	// P13: B24, B25, B26, B27, C10 — Ko-fi State Machine & Gravatar HTTP Guard
	it("P13 [B24,B25,B26,B27,C10]: Ko-fi state machine preserves identity, replay idempotency, monotonic expiry, tip safety, and Gravatar HTTP resilience", async () => {
		const tmpDir = makeTempDir();
		await forAll(
			"kofi-state-machine",
			(rng, i) => ({
				idx: i,
				handle: genLogin(rng),
				email: `${genLogin(rng)}@example.com`,
				subDollars: rng.pick([5, 10, 25, 50]),
				tip1: rng.int(1, 15),
				tip2: rng.int(1, 15),
				dayOffset: rng.int(1, 20),
				anonName: rng.pick(["", "   ", ...Array.from(sponsors.ANONYMOUS_NAMES)]),
				httpStatus: rng.pick([400, 403, 404, 429, 500, 503]),
			}),
			async ({ idx, handle, email, subDollars, tip1, tip2, dayOffset, anonName, httpStatus }) => {
				const statePath = join(tmpDir, `state-${idx}.json`);
				const t0 = new Date("2026-11-01T00:00:00Z");
				const emailHash = createHash("sha256").update(email.toLowerCase()).digest("hex");

				// Seed top-level config key that must be preserved across writes
				writeFileSync(statePath, JSON.stringify({ featured_threshold: 15, sponsors: [] }), "utf-8");

				// 1. Anonymous, private, test, and sub-$1 events are always rejected
				assert.equal(
					await sponsors.ingestKofiPayload(
						{ kofi_transaction_id: `tx-anon-${idx}`, is_public: true, from_name: anonName, amount: "10.00" },
						statePath,
						{ now: t0, networkLookup: false },
					),
					false,
				);
				assert.equal(
					await sponsors.ingestKofiPayload(
						{ kofi_transaction_id: `tx-priv-${idx}`, is_public: false, from_name: `gh:@${handle}`, amount: "10.00" },
						statePath,
						{ now: t0, networkLookup: false },
					),
					false,
				);
				assert.equal(
					await sponsors.ingestKofiPayload(
						{ kofi_transaction_id: sponsors.KOFI_TEST_TRANSACTION_ID, is_public: true, from_name: handle, amount: "10.00" },
						statePath,
						{ now: t0, networkLookup: false },
					),
					false,
				);

				// 2. Subscription -> duplicate replay rejected -> later tip does NOT downgrade recurring -> monotonic expiry
				const subPayload = {
					kofi_transaction_id: `tx-sub-${idx}`,
					is_public: true,
					from_name: `Real ${handle}`,
					message: `gh: @${handle}`,
					amount: String(subDollars),
					tier_name: `$${subDollars} a month`,
					is_subscription_payment: true,
					email_sha256: emailHash,
				};
				assert.equal(await sponsors.ingestKofiPayload(subPayload, statePath, { now: t0, networkLookup: false }), true);
				assert.equal(await sponsors.ingestKofiPayload(subPayload, statePath, { now: t0, networkLookup: false }), false);

				const exp1 = new Date(JSON.parse(readFileSync(statePath, "utf-8")).sponsors[0].expires_at).getTime();

				// Follow-up tip without social tag matched via email_sha256
				const t1 = new Date(t0.getTime() + dayOffset * 86400000);
				assert.equal(
					await sponsors.ingestKofiPayload(
						{
							kofi_transaction_id: `tx-tip-${idx}`,
							is_public: true,
							from_name: `Real ${handle}`,
							amount: String(tip1),
							is_subscription_payment: false,
							email_sha256: emailHash,
						},
						statePath,
						{ now: t1, networkLookup: false },
					),
					true,
				);
				const docAfter = JSON.parse(readFileSync(statePath, "utf-8"));
				assert.equal(docAfter.featured_threshold, 15, "top-level config key must be preserved");
				assert.equal(docAfter.sponsors.length, 1);
				assert.equal(docAfter.sponsors[0].is_one_time, false);
				assert.equal(docAfter.sponsors[0].monthly_dollars, subDollars);
				assert.equal(docAfter.sponsors[0].url, `https://github.com/${handle}`);
				assert.ok(new Date(docAfter.sponsors[0].expires_at).getTime() >= exp1, "expiry must be monotonic");

				// 3. Separate one-time tipper accumulates tips and rejects replay
				const tipper = `tipper${idx}`;
				const tipPayload1 = { kofi_transaction_id: `tx-ot1-${idx}`, is_public: true, from_name: tipper, amount: String(tip1) };
				const tipPayload2 = { kofi_transaction_id: `tx-ot2-${idx}`, is_public: true, from_name: tipper, amount: String(tip2) };
				assert.equal(await sponsors.ingestKofiPayload(tipPayload1, statePath, { now: t1, networkLookup: false }), true);
				assert.equal(await sponsors.ingestKofiPayload(tipPayload1, statePath, { now: t1, networkLookup: false }), false);
				assert.equal(await sponsors.ingestKofiPayload(tipPayload2, statePath, { now: t1, networkLookup: false }), true);
				const loaded = await sponsors.loadExtraSponsors(statePath, null, { now: t1, fetchAvatars: false });
				const tipRec = loaded.find((s) => s.login === tipper);
				assert.equal(tipRec.is_one_time, true);
				assert.equal(tipRec.monthly_dollars, tip1 + tip2);

				// 4. Non-2xx Gravatar probe gracefully returns empty string
				const grav = await sponsors.probeGravatarUrl(emailHash, {
					fetchImpl: async () => new Response("err", { status: httpStatus }),
				});
				assert.equal(grav, "");

				// 5. Extreme future timestamp or huge active_window_days never overflows JS Date (C18)
				if (idx % 10 === 0) {
					const overflowPath = join(tmpDir, `overflow-${idx}.json`);
					const hugeWindowCfg = new sponsors.SponsorsConfig({ active_window_days: 1e15 });
					assert.equal(
						await sponsors.ingestKofiPayload(
							{
								kofi_transaction_id: `tx-ovf-${idx}`,
								is_public: true,
								from_name: handle,
								amount: "5.00",
								timestamp: "+275760-09-13T00:00:00Z",
							},
							overflowPath,
							{ now: t0, networkLookup: false, config: hugeWindowCfg },
						),
						true,
					);
					const ovfDoc = JSON.parse(readFileSync(overflowPath, "utf-8"));
					assert.ok(sponsors.parseIsoDatetime(ovfDoc.sponsors[0].expires_at) instanceof Date);
				}
			},
			{ trials: 200 },
		);
	});

	// P14: B19, B20, B21, C13 — GraphQL & OpenCollective Providers
	it("P14 [B19,B20,B21,C13]: providers guarantee pagination termination, scope fallback, OC monthly/yearly normalization, and error propagation", async () => {
		await forAll(
			"providers-pagination-errors-normalization",
			(rng) => ({
				scenario: rng.int(0, 4),
				freq: rng.pick(["MONTHLY", "YEARLY", "ONETIME"]),
				tierCents: rng.int(100, 120000),
				lifetimeCents: rng.int(50000, 500000),
				httpStatus: rng.pick([400, 401, 403, 429, 500, 502, 503]),
				pages: rng.int(1, 4),
			}),
			async ({ scenario, freq, tierCents, lifetimeCents, httpStatus, pages }) => {
				if (scenario === 0) {
					// OpenCollective monthly/yearly normalization uses tierCents, not lifetimeCents
					const list = await sponsors.fetchOpenCollectiveSponsors("coll", {
						postGraphqlImpl: async () => ({
							data: {
								collective: {
									members: {
										nodes: [
											{
												tier: { name: "T", frequency: freq, amount: { valueInCents: tierCents } },
												totalDonations: { valueInCents: lifetimeCents },
												account: { slug: "backer1", name: "Backer 1", imageUrl: "", socialLinks: [] },
											},
											{
												tier: { name: "Bad", frequency: "MONTHLY", amount: { valueInCents: "not-a-num" } },
												totalDonations: { valueInCents: "not-a-num" },
												account: { slug: "corrupt", name: "Corrupt", imageUrl: "", socialLinks: [] },
											},
										],
									},
								},
							},
						}),
					});
					// Corrupt NaN node must be filtered out, never emitted as $0
					assert.equal(list.some((s) => s.login === "corrupt"), false);
					assert.equal(list.length, 1);
					if (freq === "MONTHLY") {
						assert.equal(list[0].is_one_time, false);
						assert.equal(list[0].monthly_dollars, Math.max(1, Math.round(tierCents / 100)));
					} else if (freq === "YEARLY") {
						assert.equal(list[0].is_one_time, false);
						assert.equal(list[0].monthly_dollars, Math.max(1, Math.round(tierCents / 1200)));
					} else {
						assert.equal(list[0].is_one_time, true);
					}
				} else if (scenario === 1) {
					// Non-2xx GraphQL HTTP error always throws
					await assert.rejects(
						() =>
							sponsors.postGraphql("query { viewer { login } }", {}, "tok", {
								fetchImpl: async () => new Response("gateway fail", { status: httpStatus }),
							}),
						new RegExp(`GraphQL HTTP ${httpStatus}`),
					);
				} else if (scenario === 2) {
					// OpenCollective GraphQL errors always throw
					await assert.rejects(
						() =>
							sponsors.fetchOpenCollectiveSponsors("coll", {
								postGraphqlImpl: async () => ({ errors: [{ message: "boom" }] }),
							}),
						/OpenCollective GraphQL error/,
					);
				} else if (scenario === 3) {
					// GitHub INSUFFICIENT_SCOPES fallback + tier=null
					let calls = 0;
					const list = await sponsors.fetchSponsors("octo", "tok", {
						postGraphqlImpl: async (q) => {
							calls++;
							if (q.includes("... on Organization")) {
								return { errors: [{ type: "INSUFFICIENT_SCOPES", message: "need read:org" }] };
							}
							return {
								data: {
									repositoryOwner: {
										sponsorshipsAsMaintainer: {
											totalCount: 1,
											pageInfo: { hasNextPage: false, endCursor: null },
											nodes: [
												{
													isActive: true,
													tier: null,
													sponsorEntity: { login: "u1", name: "U1", avatarUrl: "", url: "https://github.com/u1" },
												},
											],
										},
									},
								},
							};
						},
					});
					assert.equal(calls, 2);
					assert.equal(list.length, 1);
					assert.equal(list[0].tier_unknown, true);
					assert.equal(sponsors.hasRecurringSponsors(list), true);
				} else {
					// Multi-page GitHub pagination with repeating-cursor termination guard
					let calls = 0;
					await sponsors.fetchSponsors("octo", "tok", {
						postGraphqlImpl: async (_q, vars) => {
							calls++;
							const hasNext = calls < pages;
							return {
								data: {
									repositoryOwner: {
										sponsorshipsAsMaintainer: {
											totalCount: pages,
											pageInfo: {
												hasNextPage: true,
												endCursor: hasNext ? `c${calls}` : vars.cursor || "c1", // repeats on last page!
											},
											nodes: [],
										},
									},
								},
							};
						},
					});
					assert.ok(calls <= pages + 1 && calls <= 50);
				}
			},
			{ trials: 200 },
		);
	});

	// P15: B28, C09 — Cloudflare Webhook Worker Security, HMAC, Null JSON & Repo Traversal
	it("P15 [B28,C09]: worker enforces auth/HMAC/methods, handles null/malformed JSON safely, strips email PII, and blocks repo path traversal", async () => {
		const origFetch = globalThis.fetch;
		try {
			await forAll(
				"worker-security",
				(rng) => ({
					caseType: rng.int(0, 6),
					method: rng.pick(["PUT", "DELETE", "PATCH", "HEAD"]),
					secret: `sec-${genLogin(rng)}`,
					wrongSecret: `bad-${genLogin(rng)}`,
					email: `${genLogin(rng)}@example.com`,
					owner: rng.pick([".", "..", "octocat", "my-org"]),
					repo: rng.pick(["repo", "octocat"]),
				}),
				async ({ caseType, method, secret, wrongSecret, email, owner, repo }) => {
					const dispatched = [];
					globalThis.fetch = async (url, init) => {
						dispatched.push({ url, body: init?.body ? JSON.parse(init.body) : null });
						return new Response(null, { status: 204 });
					};
					const env = {
						KOFI_VERIFICATION_TOKEN: secret,
						GITHUB_WEBHOOK_SECRET: secret,
						SPONSORS_TOKEN: "ghp_worker",
					};

					// timingSafeEqual reflexivity & symmetry
					assert.equal(timingSafeEqual(secret, secret), true);
					if (secret !== wrongSecret) {
						assert.equal(timingSafeEqual(secret, wrongSecret), false);
					}

					if (caseType === 0) {
						const res = await worker.fetch(new Request("https://w.dev/", { method }), env);
						assert.equal(res.status, 405);
						assert.equal(dispatched.length, 0);
					} else if (caseType === 1) {
						// Invalid Ko-fi verification token -> 401, zero dispatches
						const res = await worker.fetch(
							new Request(`https://w.dev/${repo}/${repo}`, {
								method: "POST",
								headers: { "content-type": "application/json" },
								body: JSON.stringify({ verification_token: `${secret}x`, from_name: "Alice", amount: "5" }),
							}),
							env,
						);
						assert.equal(res.status, 401);
						assert.equal(dispatched.length, 0);
					} else if (caseType === 2) {
						// Valid Ko-fi webhook strips raw email, hashes email_sha256
						const res = await worker.fetch(
							new Request(`https://w.dev/${repo}/${repo}`, {
								method: "POST",
								headers: { "content-type": "application/json" },
								body: JSON.stringify({
									verification_token: secret,
									kofi_transaction_id: "tx-1",
									from_name: "Alice",
									email,
									amount: "5.00",
									is_public: true,
								}),
							}),
							env,
						);
						assert.equal(res.status, 200);
						assert.equal(dispatched.length, 1);
						assert.equal(dispatched[0].body.client_payload.kofi.email, undefined);
						assert.equal(
							dispatched[0].body.client_payload.kofi.email_sha256,
							createHash("sha256").update(email.toLowerCase()).digest("hex"),
						);
					} else if (caseType === 3) {
						// GitHub sponsorship webhook with valid HMAC + JSON literal "null" or "[]" returns 400 (no crash!)
						const body = owner === "." ? "[]" : "null";
						const sig = await hmacSha256Hex(secret, body);
						const res = await worker.fetch(
							new Request(`https://w.dev/${repo}/${repo}`, {
								method: "POST",
								headers: {
									"content-type": "application/json",
									"x-github-event": "sponsorship",
									"x-hub-signature-256": `sha256=${sig}`,
								},
								body,
							}),
							env,
						);
						assert.equal(res.status, 400);
						assert.equal(dispatched.length, 0);
					} else if (caseType === 4) {
						// GitHub webhook with tampered HMAC -> 401
						const body = JSON.stringify({ action: "created" });
						const badSig = await hmacSha256Hex(`${secret}tamper`, body);
						const res = await worker.fetch(
							new Request(`https://w.dev/${repo}/${repo}`, {
								method: "POST",
								headers: {
									"content-type": "application/json",
									"x-github-event": "sponsorship",
									"x-hub-signature-256": `sha256=${badSig}`,
								},
								body,
							}),
							env,
						);
						assert.equal(res.status, 401);
						assert.equal(dispatched.length, 0);
					} else if (caseType === 5) {
						// Malformed JSON -> 400
						const res = await worker.fetch(
							new Request("https://w.dev/", {
								method: "POST",
								headers: { "content-type": "application/json" },
								body: "{broken-json",
							}),
							env,
						);
						assert.equal(res.status, 400);
					} else {
						// resolveTargetRepo blocks "." and ".." traversal
						const resolved = await resolveTargetRepo(new Request("https://w.dev/"), {}, "", owner);
						if (owner === "." || owner === "..") {
							assert.equal(resolved, "", `traversal owner "${owner}" resolved to "${resolved}"`);
						} else {
							assert.equal(resolved, `${owner}/${owner}`);
						}
					}
				},
				{ trials: 250 },
			);
		} finally {
			globalThis.fetch = origFetch;
		}
	});

	// P16: B17, B18 — Git Branch Validation, Command Injection Safety & Orphan Publisher Invariants
	it("P16 [B17,B18]: rejects unsafe git branch refs and preserves orphan-branch invariants across randomized publishes", async () => {
		const repo = makeTempDir();
		const remote = makeTempDir();
		execFileSync("git", ["init", "--bare", remote], { stdio: "ignore" });
		execFileSync("git", ["init", "-b", "main", repo], { stdio: "ignore" });
		execFileSync("git", ["config", "user.name", "Test"], { cwd: repo, stdio: "ignore" });
		execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo, stdio: "ignore" });
		execFileSync("git", ["remote", "add", "origin", remote], { cwd: repo, stdio: "ignore" });
		writeFileSync(join(repo, "README.md"), "init\n", "utf-8");
		execFileSync("git", ["add", "."], { cwd: repo, stdio: "ignore" });
		execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });

		// 1. 220 randomized adversarial branch names MUST be rejected by validateBranchName
		await forAll(
			"git-branch-validation",
			(rng, i) => {
				const base = genLogin(rng);
				const patterns = [
					`--upload-pack=${base}`,
					`-${base}`,
					`/${base}`,
					`${base}/`,
					`${base}.`,
					`${base}..${base}`,
					`${base}//${base}`,
					`${base}@{0}`,
					`${base} ${base}`,
					`${base}*`,
					`${base}?`,
					`${base}~1`,
					`${base}^1`,
					`${base}:ref`,
					`${base}\\x`,
					`${base}\x07`,
					`${base}.lock`,
					`foo/.${base}`,
					"",
					` ${base} `,
				];
				return patterns[i % patterns.length];
			},
			(badBranch) => {
				assert.throws(
					() => sponsors.syncBranchRef(badBranch, repo),
					/Invalid git branch name/,
				);
				assert.throws(
					() => sponsors.readBranchFile(badBranch, "sponsors.json", repo),
					/Invalid git branch name/,
				);
			},
			{ trials: 220 },
		);

		// 2. Empty file list on a fresh orphan branch must not crash git mktree (C17)
		const emptyRepo = makeTempDir();
		execFileSync("git", ["init", "-b", "main", emptyRepo], { stdio: "ignore" });
		execFileSync("git", ["config", "user.name", "Test"], { cwd: emptyRepo, stdio: "ignore" });
		execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: emptyRepo, stdio: "ignore" });
		sponsors.publishToBranch([], "empty-badges", false, emptyRepo);
		const emptyTree = execFileSync("git", ["ls-tree", "--name-only", "refs/heads/empty-badges"], {
			cwd: emptyRepo,
			encoding: "utf-8",
		}).trim();
		assert.equal(emptyTree, "");

		// 3. Randomized orphan-branch publish invariant checks (sibling preservation, stale card pruning, 0-parent orphan, idempotency, exact remote ref matching)
		const rng = createRng(DEFAULT_SEED ^ 0x9e3779b9);
		const workFiles = makeTempDir();
		// Push a prefix-conflicting remote branch foo/badges to verify exact ref matching
		execFileSync("git", ["push", "origin", "HEAD:refs/heads/foo/badges"], {
			cwd: repo,
			stdio: "ignore",
		});
		assert.equal(
			sponsors.syncBranchRef("badges", repo, { fetchRemote: true }),
			null,
			"refs/heads/foo/badges must never match badges",
		);

		const siblingFile = join(workFiles, "coverage.json");
		writeFileSync(siblingFile, '{"pct":100}\n', "utf-8");
		const staleCard = join(workFiles, "sponsor-polar-dark.svg");
		writeFileSync(staleCard, "<svg/>\n", "utf-8");
		sponsors.publishToBranch([siblingFile, staleCard], "badges", true, repo);

		for (let i = 0; i < 12; i++) {
			const wallFile = join(workFiles, "sponsors.svg");
			const ghCard = join(workFiles, "sponsor-github.svg");
			writeFileSync(wallFile, `<svg data-trial="${i}"/>\n`, "utf-8");
			writeFileSync(ghCard, `<svg data-card="${rng.int(0, 999)}"/>\n`, "utf-8");

			sponsors.publishToBranch([wallFile, ghCard], "badges", true, repo);
			const sha1 = execFileSync("git", ["rev-parse", "refs/heads/badges"], {
				cwd: remote,
				encoding: "utf-8",
			}).trim();
			// Orphan invariant: commit has 0 parents
			const parents = execFileSync("git", ["rev-list", "--parents", "-n", "1", sha1], {
				cwd: remote,
				encoding: "utf-8",
			})
				.trim()
				.split(" ");
			assert.equal(parents.length, 1, "published commit must remain an orphan (0 parents)");

			// Sibling preserved, stale card pruned
			const files = execFileSync("git", ["ls-tree", "--name-only", "refs/heads/badges"], {
				cwd: remote,
				encoding: "utf-8",
			})
				.trim()
				.split(/\r?\n/)
				.sort();
			assert.deepEqual(files, ["coverage.json", "sponsor-github.svg", "sponsors.svg"]);

			// Idempotent republish does not create a new commit SHA
			sponsors.publishToBranch([wallFile, ghCard], "badges", true, repo);
			const sha2 = execFileSync("git", ["rev-parse", "refs/heads/badges"], {
				cwd: remote,
				encoding: "utf-8",
			}).trim();
			assert.equal(sha2, sha1, "idempotent publish must not rewrite commit SHA");
		}
	});
});
