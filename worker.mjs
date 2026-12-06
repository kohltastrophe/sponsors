/**
 * Cloudflare Worker: Ko-fi & GitHub Sponsors Webhook -> GitHub repository_dispatch Relay
 */

const KOFI_TEST_TX = "00000000-1111-2222-3333-444444444444";
const KOFI_TEST_EMAIL = "jo.example@example.com";
const ENC = new TextEncoder();
const VALID_SEG = (s) => /^[A-Za-z0-9_.-]+$/.test(s) && s !== "." && s !== "..";

let cachedTokenRepo = { token: "", repo: "" };

const toHex = (buf) =>
	Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

const jsonRes = (body, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});

/** Emits a non-PII structured event line for `wrangler tail` and Cloudflare Worker Logs. */
const logEvent = (kind, fields) =>
	console.info(JSON.stringify({ service: "sponsors-webhook", kind, ...fields }));

const ghHeaders = (token, extra = {}) => ({
	Authorization: `Bearer ${token}`,
	Accept: "application/vnd.github+json",
	"User-Agent": "sponsors-webhook-worker/1.0",
	"X-GitHub-Api-Version": "2022-11-28",
	...extra,
});

export async function sha256Hex(input) {
	return toHex(await crypto.subtle.digest("SHA-256", ENC.encode(input)));
}

export async function hmacSha256Hex(secret, message) {
	const key = await crypto.subtle.importKey(
		"raw", ENC.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
	);
	return toHex(await crypto.subtle.sign("HMAC", key, ENC.encode(message)));
}

export function timingSafeEqual(a, b) {
	if (typeof a !== "string" || typeof b !== "string") return false;
	const aBytes = ENC.encode(a);
	const bBytes = ENC.encode(b);
	if (aBytes.byteLength !== bBytes.byteLength) return false;
	let diff = 0;
	for (let i = 0; i < aBytes.byteLength; i++) diff |= aBytes[i] ^ bBytes[i];
	return diff === 0;
}

export function resolveDispatchToken(env) {
	return (env.SPONSORS_TOKEN || env.GITHUB_TOKEN || env.GITHUB_DISPATCH_TOKEN || "").trim();
}

export async function resolveTargetRepo(request, env, token, fallbackOwner = "") {
	if (URL.canParse(request.url)) {
		const m = new URL(request.url).pathname.match(/^\/([^/]+)\/([^/]+)\/?$/);
		if (m && VALID_SEG(m[1]) && VALID_SEG(m[2])) return `${m[1]}/${m[2]}`;
	}
	const envRepo = (env.GITHUB_REPO || "").trim();
	if (envRepo) return envRepo;

	const cleanOwner = String(fallbackOwner || "").trim();
	if (VALID_SEG(cleanOwner)) return `${cleanOwner}/${cleanOwner}`;
	if (!token) return "";
	if (cachedTokenRepo.token === token && cachedTokenRepo.repo) return cachedTokenRepo.repo;

	const res = await fetch("https://api.github.com/user", { headers: ghHeaders(token) }).catch(
		() => null,
	);
	if (res?.ok) {
		const login = String((await res.json().catch(() => null))?.login || "").trim();
		if (VALID_SEG(login)) {
			cachedTokenRepo = { token, repo: `${login}/${login}` };
			return cachedTokenRepo.repo;
		}
	}
	return "";
}

async function dispatchToGitHub(request, env, eventType, clientPayload, fallbackOwner = "") {
	const token = resolveDispatchToken(env);
	if (!token) {
		return new Response(
			"Missing SPONSORS_TOKEN (or GITHUB_TOKEN / GITHUB_DISPATCH_TOKEN) secret on Worker",
			{ status: 500 },
		);
	}
	const repo = await resolveTargetRepo(request, env, token, fallbackOwner);
	if (!repo) {
		return new Response(
			"Could not resolve target GitHub repository; set GITHUB_REPO or post to /<owner>/<repo>",
			{ status: 500 },
		);
	}
	const res = await fetch(`https://api.github.com/repos/${repo}/dispatches`, {
		method: "POST",
		headers: ghHeaders(token, { "Content-Type": "application/json" }),
		body: JSON.stringify({ event_type: eventType, client_payload: clientPayload }),
	});
	if (!res.ok) {
		logEvent(eventType, { status: "dispatch_failed", http_status: res.status, repo });
		return new Response(`GitHub dispatch failed (${res.status}): ${await res.text()}`, { status: 502 });
	}
	logEvent(eventType, { status: "dispatched", repo });
	return jsonRes({ ok: true, dispatched: eventType, repo });
}

async function handleGitHubWebhook(request, env, ghEvent) {
	if (!env.GITHUB_WEBHOOK_SECRET) {
		logEvent("github", { status: "missing_secret", gh_event: ghEvent });
		return new Response("GitHub webhook secret not configured", { status: 401 });
	}
	const rawBody = await request.text();
	const expected = `sha256=${await hmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, rawBody)}`;
	if (!timingSafeEqual(request.headers.get("x-hub-signature-256") || "", expected)) {
		logEvent("github", { status: "rejected_signature", gh_event: ghEvent });
		return new Response("Invalid GitHub webhook signature", { status: 401 });
	}
	if (ghEvent === "ping") {
		logEvent("github", { status: "pong" });
		return jsonRes({ ok: true, pong: true });
	}
	if (ghEvent !== "sponsorship") {
		logEvent("github", { status: "ignored", gh_event: ghEvent });
		return jsonRes({ ok: true, ignored: ghEvent });
	}

	let payload;
	try {
		payload = JSON.parse(rawBody);
	} catch {
		return new Response("Invalid JSON payload", { status: 400 });
	}
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
		return new Response("Invalid JSON payload", { status: 400 });
	}
	const owner = typeof payload.sponsorship?.sponsorable?.login === "string"
		? payload.sponsorship.sponsorable.login
		: "";
	return dispatchToGitHub(request, env, "sponsors-updated", { action: payload.action || "" }, owner);
}

async function extractKofiPayloadJson(request) {
	const ct = request.headers.get("content-type") || "";
	try {
		let parsed = null;
		if (ct.includes("application/x-www-form-urlencoded") || ct.includes("multipart/form-data")) {
			const raw = (await request.formData()).get("data");
			if (typeof raw !== "string") return { status: "missing" };
			parsed = JSON.parse(raw);
		} else if (ct.includes("application/json")) {
			const body = await request.json();
			if (!body || typeof body !== "object") return { status: "missing" };
			parsed = typeof body.data === "string" ? JSON.parse(body.data) : body;
		} else {
			return { status: "missing" };
		}
		return parsed && typeof parsed === "object" ? { status: "ok", payload: parsed } : { status: "invalid" };
	} catch {
		return { status: "invalid" };
	}
}

async function handleKofiWebhook(request, env) {
	const parsed = await extractKofiPayloadJson(request);
	if (parsed.status !== "ok") {
		const ct = (request.headers.get("content-type") || "").split(";")[0].trim();
		logEvent("kofi", { status: "bad_payload", reason: parsed.status, ...(parsed.status === "missing" ? { content_type: ct } : {}) });
		return new Response(parsed.status === "missing" ? "Missing Ko-fi data payload" : "Invalid JSON in Ko-fi payload", { status: 400 });
	}
	const { payload } = parsed;
	if (!env.KOFI_VERIFICATION_TOKEN || !timingSafeEqual(payload.verification_token || "", env.KOFI_VERIFICATION_TOKEN)) {
		logEvent("kofi", { status: "rejected_token", has_secret: Boolean(env.KOFI_VERIFICATION_TOKEN) });
		return new Response("Invalid verification token", { status: 401 });
	}

	const emailRaw = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
	const txId = typeof payload.kofi_transaction_id === "string" ? payload.kofi_transaction_id.trim() : "";
	if (txId === KOFI_TEST_TX || emailRaw === KOFI_TEST_EMAIL) {
		logEvent("kofi", { status: "skipped_test", type: String(payload.type || ""), is_public: payload.is_public !== false });
		return jsonRes({ ok: true, test: true });
	}
	if (payload.is_public === false) {
		logEvent("kofi", { status: "skipped_private", type: String(payload.type || "") });
		return jsonRes({ ok: true, skipped: "private" });
	}

	logEvent("kofi", {
		status: "forwarding",
		type: String(payload.type || "Donation"),
		is_subscription: Boolean(payload.is_subscription_payment),
		has_tx_id: Boolean(txId),
	});
	return dispatchToGitHub(request, env, "kofi-webhook", {
		kofi: {
			message_id: payload.message_id || "",
			kofi_transaction_id: txId,
			timestamp: payload.timestamp || new Date().toISOString(),
			type: payload.type || "Donation",
			is_public: payload.is_public !== false,
			from_name: payload.from_name || "",
			message: payload.message || "",
			amount: payload.amount || "0",
			currency: payload.currency || "USD",
			is_subscription_payment: Boolean(payload.is_subscription_payment),
			is_first_subscription_payment: Boolean(payload.is_first_subscription_payment),
			tier_name: payload.tier_name || "",
			email_sha256: emailRaw ? await sha256Hex(emailRaw) : "",
		},
	});
}

export default {
	async fetch(request, env) {
		if (request.method === "GET") return jsonRes({ ok: true, service: "sponsors-webhook" });
		if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
		const ghEvent = request.headers.get("x-github-event");
		return ghEvent ? handleGitHubWebhook(request, env, ghEvent) : handleKofiWebhook(request, env);
	},
};
