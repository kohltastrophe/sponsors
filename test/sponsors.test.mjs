import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import * as sponsors from "../sponsors.mjs";
import worker, { hmacSha256Hex } from "../worker.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SPONSORS_MJS = join(REPO_ROOT, "sponsors.mjs");
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makePngBuffer(size = 16, fill = 0x42) {
	const buf = Buffer.alloc(Math.max(PNG_MAGIC.length, size), fill);
	PNG_MAGIC.copy(buf, 0);
	return buf;
}

describe("sponsors", () => {
	const fixedNow = new Date("2026-11-05T12:00:00Z");
	let savedEnv;
	let tempDirs = [];

	function makeTempDir() {
		const dir = mkdtempSync(join(tmpdir(), "sponsors-test-"));
		tempDirs.push(dir);
		return dir;
	}

	beforeEach(() => {
		savedEnv = { ...process.env };
		process.env.GITHUB_LOGIN = "";
		process.env.KOFI_HANDLE = "";
		process.env.OPENCOLLECTIVE_SLUG = "";
		process.env.INPUT_LOGIN = "";
		process.env.INPUT_KOFI = "";
		process.env.INPUT_OPENCOLLECTIVE = "";
		process.env.GITHUB_REPOSITORY_OWNER = "";
		process.env.GITHUB_REPOSITORY = "";
		process.env.EXTRA_SPONSORS_JSON = "";
		process.env.KOFI_WEBHOOK_PAYLOAD = "";
		process.env.INPUT_KOFI_PAYLOAD = "";
		process.env.SPONSORS_FEATURED_THRESHOLD = "";
		process.env.SPONSORS_ACTIVE_WINDOW_DAYS = "";
		process.env.SPONSORS_KOFI_TIERS = "";
		process.env.SPONSORS_ALLOWED_HOSTS = "";
		process.env.SPONSORS_EXCLUDE = "";
		process.env.SPONSORS_INCLUDE_PAST = "";
		process.env.GITHUB_ACTIONS = "";
		process.env.GITHUB_EVENT_NAME = "";
		process.env.GITHUB_EVENT_PATH = "";
		process.env.GITHUB_OUTPUT = "";
		process.env.GITHUB_STEP_SUMMARY = "";
		process.env.INPUT_TOKEN = "";
		process.env["INPUT_PUSH-TOKEN"] = "";
		process.env["INPUT_DRY-RUN"] = "";
		process.env["INPUT_FEATURED-THRESHOLD"] = "";
	});

	afterEach(() => {
		process.env = savedEnv;
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("loads funding defaults and falls back to git remote and CI env", () => {
		const repo = makeTempDir();
		const funding = join(repo, ".github", "FUNDING.yml");
		mkdirSync(dirname(funding), { recursive: true });
		writeFileSync(
			funding,
			"github: [octocat]\nko_fi: octokofi # comment\nopen_collective: octocollective\n",
			"utf-8",
		);

		const defaults1 = sponsors.loadFundingDefaults(funding, repo);
		assert.equal(defaults1[0], "octocat");
		assert.equal(defaults1[1], "octokofi");
		assert.equal(defaults1.open_collective, "octocollective");
		assert.equal(
			sponsors.kofiProfileUrl(defaults1[1]),
			"https://ko-fi.com/octokofi",
		);

		// Without FUNDING.yml, falls back to git remote origin owner even if CI env is set
		unlinkSync(funding);
		execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
		execFileSync(
			"git",
			["remote", "add", "origin", "https://github.com/torvalds/linux.git"],
			{ cwd: repo, stdio: "ignore" },
		);
		process.env.GITHUB_REPOSITORY_OWNER = "ci-owner";
		process.env.GITHUB_REPOSITORY = "ci-owner/repo";

		const defaults2 = sponsors.loadFundingDefaults(funding, repo);
		assert.equal(defaults2[0], "torvalds");
		assert.equal(defaults2[1], "torvalds");

		// Without git remote or FUNDING.yml, falls back to GITHUB_REPOSITORY
		execFileSync("git", ["remote", "remove", "origin"], {
			cwd: repo,
			stdio: "ignore",
		});
		process.env.GITHUB_REPOSITORY_OWNER = "";
		process.env.GITHUB_REPOSITORY = "monalisa/octo-repo";

		const defaults3 = sponsors.loadFundingDefaults(funding, repo);
		assert.equal(defaults3[0], "monalisa");
		assert.equal(defaults3[1], "monalisa");
	});

	it("falls back when token lacks read:org scope and handles tier=null CTA state", async () => {
		const queriesSent = [];

		async function fakePostGraphql(query) {
			queriesSent.push(query);
			if (query.includes("... on Organization")) {
				return {
					errors: [
						{
							type: "INSUFFICIENT_SCOPES",
							message:
								"The 'login' field requires one of the following scopes: ['read:org']",
						},
					],
				};
			}
			return {
				data: {
					repositoryOwner: {
						sponsorshipsAsMaintainer: {
							totalCount: 2,
							pageInfo: { hasNextPage: false, endCursor: null },
							nodes: [
								{
									isActive: true,
									tier: {
										name: "$5 a month",
										monthlyPriceInDollars: 5,
										isOneTime: false,
									},
									sponsorEntity: {
										login: "ada",
										name: "Ada Lovelace",
										avatarUrl: "",
										url: "https://github.com/ada",
									},
								},
								{
									isActive: true,
									tier: null,
									sponsorEntity: {
										login: "grace",
										name: "Grace Hopper",
										avatarUrl: "",
										url: "https://github.com/grace",
									},
								},
							],
						},
					},
				},
			};
		}

		const result = await sponsors.fetchSponsors("octocat", "ghp_test_token", {
			postGraphqlImpl: fakePostGraphql,
			fetchAvatars: false,
		});

		assert.equal(queriesSent.length, 2);
		assert.ok(queriesSent[0].includes("... on Organization"));
		assert.ok(!queriesSent[1].includes("... on Organization"));
		assert.equal(result.length, 2);
		assert.equal(result[0].login, "ada");
		assert.equal(result[0].monthly_dollars, 5);
		assert.equal(result[0].is_one_time, false);
		assert.equal(result[1].login, "grace");
		assert.equal(result[1].tier_unknown, true);

		// Even if only tier=null sponsors exist (e.g. default GITHUB_TOKEN), CTA cards flip to active
		assert.equal(sponsors.hasRecurringSponsors([result[1]]), true);
	});

	it("loads config overrides, preserves keys on write, and normalizes non-USD currencies", async () => {
		const dir = makeTempDir();
		const state = join(dir, "sponsors.json");
		writeFileSync(
			state,
			`${JSON.stringify(
				{
					featured_threshold: 10,
					active_window_days: 60,
					kofi_tiers: { "gold member": 15 },
					allowed_hosts: ["example.org"],
					sponsors: [],
				},
				null,
				2,
			)}\n`,
			"utf-8",
		);

		const cfg = sponsors.loadSponsorsConfig(state);
		assert.equal(cfg.featured_threshold, 10);
		assert.equal(cfg.active_window_days, 60);
		assert.equal(cfg.kofi_tiers["gold member"], 15);
		assert.ok(cfg.allowed_hosts.has("example.org"));
		assert.ok(cfg.allowed_hosts.has("www.example.org"));

		assert.equal(
			await sponsors.ingestKofiPayload(
				{
					kofi_transaction_id: "tx-cfg-1",
					is_public: true,
					from_name: "Ada (@ada)",
					amount: "15.00",
					tier_name: "Gold Member",
					is_subscription_payment: true,
				},
				state,
				{ now: fixedNow, networkLookup: false },
			),
			true,
		);

		// 500 JPY (~$3.35) one-time tip converts to $3 USD instead of $500 Featured
		assert.equal(
			await sponsors.ingestKofiPayload(
				{
					kofi_transaction_id: "tx-jpy-1",
					is_public: true,
					from_name: "Ken (@ken)",
					amount: "500",
					currency: "JPY",
					is_subscription_payment: false,
				},
				state,
				{ now: fixedNow, networkLookup: false },
			),
			true,
		);

		const writtenDoc = JSON.parse(readFileSync(state, "utf-8"));
		assert.equal(writtenDoc.featured_threshold, 10);
		assert.equal(writtenDoc.active_window_days, 60);
		assert.deepEqual(writtenDoc.kofi_tiers, { "gold member": 15 });
		assert.equal(writtenDoc.sponsors.length, 2);
		assert.equal(writtenDoc.sponsors[0].monthly_dollars, 15);
		assert.equal(writtenDoc.sponsors[0].expires_at, "2027-01-04T12:00:00Z");
		assert.equal(writtenDoc.sponsors[1].login, "ken");
		assert.equal(writtenDoc.sponsors[1].monthly_dollars, 3);

		const loaded = await sponsors.loadExtraSponsors(state, null, {
			now: fixedNow,
			fetchAvatars: false,
		});
		const svg = sponsors.renderSponsorsSvg(loaded, {
			featuredThreshold: cfg.featured_threshold,
		});
		assert.ok(svg.includes("avatar-ring-featured"));
	});

	it("skips anonymous and official Ko-fi test webhook events", async () => {
		const dir = makeTempDir();
		const state = join(dir, "sponsors.json");

		for (const anonName of [
			"",
			"   ",
			"Anonymous",
			"Someone",
			"Supporter",
			"a supporter",
			"unknown",
		]) {
			const updated = await sponsors.ingestKofiPayload(
				{
					is_public: true,
					from_name: anonName,
					message: "Keep up the great work!",
					amount: "10.00",
				},
				state,
				{ now: fixedNow, networkLookup: false },
			);
			assert.equal(updated, false, `Expected '${anonName}' to be skipped`);
		}

		assert.equal(
			await sponsors.ingestKofiPayload(
				{
					kofi_transaction_id: "00000000-1111-2222-3333-444444444444",
					is_public: true,
					from_name: "Jo",
					message: "Good luck with the integration!",
					amount: "3.00",
					email: "jo.example@example.com",
				},
				state,
				{ now: fixedNow, networkLookup: false },
			),
			false,
		);

		assert.equal(
			await sponsors.ingestKofiPayload(
				{
					is_public: true,
					from_name: "Jo",
					amount: "3.00",
					email_sha256: createHash("sha256")
						.update("jo.example@example.com")
						.digest("hex"),
				},
				state,
				{ now: fixedNow, networkLookup: false },
			),
			false,
		);

		// Anonymous display name WITH an explicit @github tag in message IS ingested under the GitHub handle
		assert.equal(
			await sponsors.ingestKofiPayload(
				{
					kofi_transaction_id: "tx-real-1",
					is_public: true,
					from_name: "Anonymous",
					message: "gh: @octocat",
					amount: "5.00",
				},
				state,
				{ now: fixedNow, networkLookup: false },
			),
			true,
		);

		const loaded = await sponsors.loadExtraSponsors(state, null, {
			now: fixedNow,
			fetchAvatars: false,
		});
		assert.equal(loaded.length, 1);
		assert.equal(loaded[0].login, "octocat");
		assert.equal(loaded[0].name, "octocat");
		assert.equal(loaded[0].url, "https://github.com/octocat");
	});

	it("preserves identity across email_sha256 renewals and one-time tips", async () => {
		const dir = makeTempDir();
		const state = join(dir, "sponsors.json");
		const adaHash = createHash("sha256").update("ada@example.com").digest("hex");

		// 1. Subscribes at $25/mo Featured tier with @ada in message
		assert.equal(
			await sponsors.ingestKofiPayload(
				{
					kofi_transaction_id: "tx-sub-1",
					is_public: true,
					from_name: "Ada Lovelace",
					message: "gh: @ada",
					amount: "25.00",
					tier_name: "$25 a month",
					is_subscription_payment: true,
					email_sha256: adaHash,
				},
				state,
				{ now: fixedNow, networkLookup: false },
			),
			true,
		);

		// 2. Month 2 renewal without social tags matches via email_sha256
		assert.equal(
			await sponsors.ingestKofiPayload(
				{
					kofi_transaction_id: "tx-sub-2",
					is_public: true,
					from_name: "Ada Lovelace",
					message: "",
					amount: "25.00",
					tier_name: "$25 a month",
					is_subscription_payment: true,
					email_sha256: adaHash,
				},
				state,
				{ now: fixedNow, networkLookup: false },
			),
			true,
		);

		// 3. Same user sends a $3 one-time tip -> does not downgrade recurring tier
		assert.equal(
			await sponsors.ingestKofiPayload(
				{
					kofi_transaction_id: "tx-tip-3",
					is_public: true,
					from_name: "ada",
					amount: "3.00",
					is_subscription_payment: false,
				},
				state,
				{ now: fixedNow, networkLookup: false },
			),
			true,
		);

		const loaded = await sponsors.loadExtraSponsors(state, null, {
			now: fixedNow,
			fetchAvatars: false,
		});
		assert.equal(loaded.length, 1);
		assert.equal(loaded[0].is_one_time, false);
		assert.equal(loaded[0].login, "ada");
		assert.equal(loaded[0].monthly_dollars, 25);
		assert.equal(loaded[0].name, "Ada Lovelace");
		assert.equal(loaded[0].url, "https://github.com/ada");
	});

	it("ignores duplicate webhooks and sums cumulative one-time tips", async () => {
		const dir = makeTempDir();
		const state = join(dir, "sponsors.json");

		const payload = {
			kofi_transaction_id: "tx-100",
			is_public: true,
			from_name: "Linus (@torvalds)",
			amount: "10.00",
		};
		assert.equal(
			await sponsors.ingestKofiPayload(payload, state, {
				now: fixedNow,
				networkLookup: false,
			}),
			true,
		);
		assert.equal(
			await sponsors.ingestKofiPayload(payload, state, {
				now: fixedNow,
				networkLookup: false,
			}),
			false,
		);

		const payload2 = {
			kofi_transaction_id: "tx-101",
			is_public: true,
			from_name: "Linus (@torvalds)",
			amount: "20.00",
		};
		assert.equal(
			await sponsors.ingestKofiPayload(payload2, state, {
				now: fixedNow,
				networkLookup: false,
			}),
			true,
		);

		const loaded = await sponsors.loadExtraSponsors(state, null, {
			now: fixedNow,
			fetchAvatars: false,
		});
		assert.equal(loaded.length, 1);
		assert.equal(loaded[0].is_one_time, true);
		assert.equal(loaded[0].monthly_dollars, 30);
		assert.equal(sponsors.hasRecurringSponsors(loaded), false);
	});

	it("deduplicates across platforms, sums recurring amounts, and applies overrides/exclude", () => {
		const gh = [
			new sponsors.Sponsor({
				login: "alice",
				name: "Alice Smith",
				avatar_url: "https://github.com/alice.png?size=160",
				url: "https://github.com/alice",
				monthly_dollars: 5,
				is_one_time: false,
				platform: "github",
			}),
			new sponsors.Sponsor({
				login: "bot-user",
				name: "Bot",
				url: "https://github.com/bot-user",
				monthly_dollars: 10,
				is_one_time: false,
				platform: "github",
			}),
		];
		const kofi = [
			new sponsors.Sponsor({
				login: "alice",
				name: "alice",
				avatar_url: "",
				url: "https://github.com/alice",
				monthly_dollars: 20,
				is_one_time: false,
				platform: "kofi",
			}),
		];
		const cfg = new sponsors.SponsorsConfig({
			exclude: ["bot-user"],
			overrides: {
				alice: { url: "https://alice.example.com" },
			},
		});
		const merged = sponsors.mergeSponsors(gh, kofi, { config: cfg });
		assert.equal(merged.length, 1);
		assert.equal(merged[0].login, "alice");
		assert.equal(merged[0].name, "Alice Smith");
		assert.equal(merged[0].monthly_dollars, 25);
		assert.equal(merged[0].is_one_time, false);
		assert.equal(merged[0].url, "https://alice.example.com");

		// One-time Ko-fi tip alongside a $5/mo GitHub sponsorship does NOT inflate recurring to $25/mo
		const kofiTip = [
			new sponsors.Sponsor({
				login: "alice",
				name: "alice",
				avatar_url: "",
				url: "https://github.com/alice",
				monthly_dollars: 25,
				is_one_time: true,
				platform: "kofi",
			}),
		];
		const mergedWithTip = sponsors.mergeSponsors([gh[0]], kofiTip);
		assert.equal(mergedWithTip.length, 1);
		assert.equal(mergedWithTip[0].is_one_time, false);
		assert.equal(mergedWithTip[0].monthly_dollars, 5);
	});

	it("persists state to orphan badges branch without dirtying main", () => {
		const repo = makeTempDir();
		execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
		execFileSync("git", ["config", "user.name", "Test"], {
			cwd: repo,
			stdio: "ignore",
		});
		execFileSync("git", ["config", "user.email", "test@example.com"], {
			cwd: repo,
			stdio: "ignore",
		});

		mkdirSync(join(repo, ".github"), { recursive: true });
		const mainExtra = join(repo, ".github", "sponsors.json");
		writeFileSync(mainExtra, '{\n  "sponsors": []\n}\n', "utf-8");
		execFileSync("git", ["add", "."], { cwd: repo, stdio: "ignore" });
		execFileSync("git", ["commit", "-m", "init"], {
			cwd: repo,
			stdio: "ignore",
		});

		const outSvg = join(repo, "out", "sponsors.svg");
		const kofi1 = JSON.stringify({
			kofi_transaction_id: "tx-b1",
			is_public: true,
			from_name: "Grace Hopper",
			amount: "25.00",
			tier_name: "$25 a month",
			is_subscription_payment: true,
		});

		execFileSync(
			process.execPath,
			[
				SPONSORS_MJS,
				"--demo",
				"--output",
				outSvg,
				"--extra",
				mainExtra,
				"--ingest-kofi",
				kofi1,
				"--branch",
				"badges",
			],
			{ cwd: repo, stdio: "pipe" },
		);

		assert.deepEqual(JSON.parse(readFileSync(mainExtra, "utf-8")), {
			sponsors: [],
		});

		const badgesJson1 = JSON.parse(
			execFileSync("git", ["show", "refs/heads/badges:sponsors.json"], {
				cwd: repo,
				encoding: "utf-8",
			}),
		);
		assert.equal(badgesJson1.sponsors.length, 1);
		assert.equal(badgesJson1.sponsors[0].login, "Grace Hopper");

		const kofi2 = JSON.stringify({
			kofi_transaction_id: "tx-b2",
			is_public: true,
			from_name: "Alan Turing",
			amount: "5.00",
			tier_name: "$5 a month",
			is_subscription_payment: true,
		});
		execFileSync(
			process.execPath,
			[
				SPONSORS_MJS,
				"--demo",
				"--output",
				outSvg,
				"--extra",
				mainExtra,
				"--ingest-kofi",
				kofi2,
				"--branch",
				"badges",
			],
			{ cwd: repo, stdio: "pipe" },
		);

		const badgesJson2 = JSON.parse(
			execFileSync("git", ["show", "refs/heads/badges:sponsors.json"], {
				cwd: repo,
				encoding: "utf-8",
			}),
		);
		assert.deepEqual(
			badgesJson2.sponsors.map((s) => s.login),
			["Grace Hopper", "Alan Turing"],
		);
	});

	it("handles Ko-fi and GitHub Sponsors webhooks in worker.mjs with URL/token routing", async () => {
		const calls = [];
		const origFetch = globalThis.fetch;
		globalThis.fetch = async (url, init) => {
			if (url === "https://api.github.com/user") {
				return new Response(JSON.stringify({ login: "auto-owner" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			calls.push({ url, init: { ...init, body: JSON.parse(init.body) } });
			return new Response(null, { status: 204 });
		};

		try {
			const env = {
				KOFI_VERIFICATION_TOKEN: "secret-kofi-token",
				SPONSORS_TOKEN: "ghp_test_dispatch",
				GITHUB_WEBHOOK_SECRET: "secret-gh-hmac",
			};

			// 1. Ko-fi test webhook -> 200 OK without calling GitHub
			let form = new URLSearchParams();
			form.set(
				"data",
				JSON.stringify({
					verification_token: "secret-kofi-token",
					kofi_transaction_id: "00000000-1111-2222-3333-444444444444",
					from_name: "Jo",
					email: "jo.example@example.com",
					amount: "3.00",
					is_public: true,
				}),
			);
			let res = await worker.fetch(
				new Request("https://example.workers.dev/", {
					method: "POST",
					headers: { "content-type": "application/x-www-form-urlencoded" },
					body: form.toString(),
				}),
				env,
			);
			assert.equal(res.status, 200);
			assert.equal(calls.length, 0);

			// 2. Real Ko-fi webhook with auto-resolved token owner repo -> dispatches kofi-webhook
			form = new URLSearchParams();
			form.set(
				"data",
				JSON.stringify({
					verification_token: "secret-kofi-token",
					kofi_transaction_id: "real-tx-42",
					message_id: "msg-42",
					from_name: "Ada (@ada)",
					email: "ada@example.com",
					amount: "25.00",
					tier_name: "$25 a month",
					is_subscription_payment: true,
					is_public: true,
				}),
			);
			res = await worker.fetch(
				new Request("https://example.workers.dev/", {
					method: "POST",
					headers: { "content-type": "application/x-www-form-urlencoded" },
					body: form.toString(),
				}),
				env,
			);
			assert.equal(res.status, 200);
			assert.equal(calls.length, 1);
			assert.equal(
				calls[0].url,
				"https://api.github.com/repos/auto-owner/auto-owner/dispatches",
			);
			assert.equal(calls[0].init.body.event_type, "kofi-webhook");
			assert.equal(calls[0].init.body.client_payload.kofi.email, undefined);
			assert.ok(calls[0].init.body.client_payload.kofi.email_sha256);

			// 3. GitHub Sponsors webhook with explicit /:owner/:repo path and valid HMAC
			const ghBody = JSON.stringify({ action: "created" });
			const sigHex = await hmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, ghBody);
			res = await worker.fetch(
				new Request("https://example.workers.dev/octocat/octocat", {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-github-event": "sponsorship",
						"x-hub-signature-256": `sha256=${sigHex}`,
					},
					body: ghBody,
				}),
				env,
			);
			assert.equal(res.status, 200);
			assert.equal(calls.length, 2);
			assert.equal(
				calls[1].url,
				"https://api.github.com/repos/octocat/octocat/dispatches",
			);
			assert.equal(calls[1].init.body.event_type, "sponsors-updated");
		} finally {
			globalThis.fetch = origFetch;
		}
	});

	it("fetches OpenCollective sponsors, populates post-merge avatars, and renders custom tier presets", async () => {
		const ocSponsors = await sponsors.fetchOpenCollectiveSponsors(
			"octocollective",
			{
				postGraphqlImpl: async () => ({
					data: {
						collective: {
							members: {
								nodes: [
									{
										tier: { name: "Backer", frequency: "MONTHLY" },
										totalDonations: { valueInCents: 1500 },
										account: {
											slug: "ada-oc",
											name: "Ada Lovelace",
											imageUrl: "https://github.com/ada.png",
											socialLinks: [
												{ type: "GITHUB", url: "https://github.com/ada" },
											],
										},
									},
								],
							},
						},
					},
				}),
			},
		);
		assert.equal(ocSponsors.length, 1);
		assert.equal(ocSponsors[0].login, "ada");
		assert.equal(ocSponsors[0].monthly_dollars, 15);

		// Combine $15/mo OpenCollective + $10/mo GitHub -> $25/mo Featured -> fetches 128px avatar
		const ghSponsors = [
			new sponsors.Sponsor({
				login: "ada",
				name: "Ada Lovelace",
				avatar_url: "https://github.com/ada.png",
				url: "https://github.com/ada",
				monthly_dollars: 10,
				is_one_time: false,
				platform: "github",
			}),
		];
		const merged = sponsors.mergeSponsors(ghSponsors, ocSponsors);
		assert.equal(merged.length, 1);
		assert.equal(merged[0].monthly_dollars, 25);

		const requestedUrls = [];
		const populated = await sponsors.populateAvatars(merged, {
			featuredThreshold: 25,
			fetchImpl: async (url) => {
				requestedUrls.push(url);
				return new Response(makePngBuffer(), {
					status: 200,
					headers: { "content-type": "image/png" },
				});
			},
		});
		assert.equal(requestedUrls.length, 1);
		assert.ok(requestedUrls[0].includes("size=128"));
		assert.ok(populated[0].avatar_data_uri.startsWith("data:image/png;base64,"));

		// Custom SponsorKit-style tier presets
		const customSvg = sponsors.renderSponsorsSvg(populated, {
			tiers: [
				{ title: "Gold Sponsors", monthlyDollars: 20, preset: "xl" },
				{ title: "Backers", monthlyDollars: 0, preset: "base" },
			],
		});
		assert.ok(customSvg.includes('width="76" height="76"'));
	});

	it("normalizes OpenCollective monthly/yearly tier amounts instead of lifetime donations", async () => {
		const oc = await sponsors.fetchOpenCollectiveSponsors("octocollective", {
			postGraphqlImpl: async () => ({
				data: {
					collective: {
						members: {
							nodes: [
								{
									tier: {
										name: "Backer",
										frequency: "MONTHLY",
										amount: { valueInCents: 500 },
									},
									// $100 lifetime over 20 months should stay $5/mo, not $100/mo
									totalDonations: { valueInCents: 10000 },
									account: {
										slug: "monthly-backer",
										name: "Monthly Backer",
										imageUrl: "",
										socialLinks: [],
									},
								},
								{
									tier: {
										name: "Annual Supporter",
										frequency: "YEARLY",
										amount: { valueInCents: 12000 },
									},
									totalDonations: { valueInCents: 24000 },
									account: {
										slug: "yearly-supporter",
										name: "Yearly Supporter",
										imageUrl: "",
										socialLinks: [],
									},
								},
							],
						},
					},
				},
			}),
		});

		assert.equal(oc.length, 2);
		assert.equal(oc[0].login, "yearly-supporter");
		assert.equal(oc[0].monthly_dollars, 10);
		assert.equal(oc[0].is_one_time, false);
		assert.equal(oc[1].login, "monthly-backer");
		assert.equal(oc[1].monthly_dollars, 5);
		assert.equal(oc[1].is_one_time, false);
	});

	it("handles astral Unicode initials/truncation, strips XML control chars, and deduplicates avatar fetches", async () => {
		const astralName = "🚀\u0007 RocketSponsorWithLongAstralName";
		const list = [
			new sponsors.Sponsor({
				login: "rocket1",
				name: astralName,
				url: "https://github.com/rocket1",
				monthly_dollars: 100,
				is_one_time: false,
			}),
			new sponsors.Sponsor({
				login: "rocket2",
				name: "Rocket Two",
				avatar_url: "https://github.com/shared.png",
				url: "https://github.com/rocket2",
				monthly_dollars: 100,
				is_one_time: false,
			}),
			new sponsors.Sponsor({
				login: "rocket3",
				name: "Rocket Three",
				avatar_url: "https://github.com/shared.png",
				url: "https://github.com/rocket3",
				monthly_dollars: 100,
				is_one_time: false,
			}),
		];

		const tiers = [{ title: "Platinum", monthlyDollars: 50, preset: "xl" }];
		const calls = [];
		const populated = await sponsors.populateAvatars(list, {
			tiers,
			fetchImpl: async (url) => {
				calls.push(url);
				return new Response(makePngBuffer(), {
					status: 200,
					headers: { "content-type": "image/png" },
				});
			},
		});

		// Shared avatar URL at xl preset (160px) is fetched only once
		assert.equal(calls.length, 1);
		assert.ok(calls[0].includes("size=160"));
		assert.equal(populated[1].avatar_data_uri, populated[2].avatar_data_uri);

		const svg = sponsors.renderSponsorsSvg(populated, { tiers });
		// No lone UTF-16 surrogates or BEL (\x07) control characters
		assert.equal(svg.isWellFormed(), true);
		assert.equal(svg.includes("\x07"), false);
		assert.ok(svg.includes(">🚀</text>"));
	});

	it("preserves sibling files like coverage.json, prunes stale cards, skips no-op pushes, and retries lease races", () => {
		const remoteDir = makeTempDir();
		execFileSync("git", ["init", "--bare", remoteDir], { stdio: "ignore" });

		const repo = makeTempDir();
		execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
		execFileSync("git", ["config", "user.name", "Test"], {
			cwd: repo,
			stdio: "ignore",
		});
		execFileSync("git", ["config", "user.email", "test@example.com"], {
			cwd: repo,
			stdio: "ignore",
		});
		execFileSync("git", ["remote", "add", "origin", remoteDir], {
			cwd: repo,
			stdio: "ignore",
		});

		// Seed remote orphan badges branch with coverage.json and a stale sponsor-polar.svg card
		const seedDir = makeTempDir();
		const covPath = join(seedDir, "coverage.json");
		const staleCard = join(seedDir, "sponsor-polar.svg");
		writeFileSync(covPath, '{"message":"98%"}\n', "utf-8");
		writeFileSync(staleCard, "<svg></svg>\n", "utf-8");
		sponsors.publishToBranch([covPath, staleCard], "badges", true, repo);

		// Publish sponsors.svg + active github/kofi cards
		const outDir = join(seedDir, "out");
		mkdirSync(outDir, { recursive: true });
		const wallPath = join(outDir, "sponsors.svg");
		const ghCard = join(outDir, "sponsor-github.svg");
		const kofiCard = join(outDir, "sponsor-kofi.svg");
		writeFileSync(wallPath, sponsors.renderEmptySvg(), "utf-8");
		writeFileSync(ghCard, sponsors.renderPlatformCardSvg("github"), "utf-8");
		writeFileSync(kofiCard, sponsors.renderPlatformCardSvg("kofi"), "utf-8");

		const remoteSha1 = sponsors.syncBranchRef("badges", repo, {
			fetchRemote: true,
		});
		sponsors.publishToBranch(
			[wallPath, ghCard, kofiCard],
			"badges",
			true,
			repo,
			{ alreadySynced: true, remoteSha: remoteSha1 },
		);

		const treeEntries = execFileSync(
			"git",
			["ls-tree", "--name-only", "refs/heads/badges"],
			{ cwd: remoteDir, encoding: "utf-8" },
		)
			.trim()
			.split(/\r?\n/)
			.sort();
		assert.deepEqual(treeEntries, [
			"coverage.json",
			"sponsor-github.svg",
			"sponsor-kofi.svg",
			"sponsors.svg",
		]);

		// Second identical publish skips redundant push when remoteSha matches tip
		const shaBeforeNoop = execFileSync(
			"git",
			["rev-parse", "refs/heads/badges"],
			{ cwd: remoteDir, encoding: "utf-8" },
		).trim();
		sponsors.publishToBranch(
			[wallPath, ghCard, kofiCard],
			"badges",
			true,
			repo,
			{ alreadySynced: true, remoteSha: shaBeforeNoop },
		);
		const shaAfterNoop = execFileSync(
			"git",
			["rev-parse", "refs/heads/badges"],
			{ cwd: remoteDir, encoding: "utf-8" },
		).trim();
		assert.equal(shaAfterNoop, shaBeforeNoop);

		// Simulate concurrent CI workflow updating coverage.json on origin/badges before sponsors pushes
		const otherClone = makeTempDir();
		execFileSync("git", ["init", "-b", "main"], {
			cwd: otherClone,
			stdio: "ignore",
		});
		execFileSync("git", ["remote", "add", "origin", remoteDir], {
			cwd: otherClone,
			stdio: "ignore",
		});
		const covPath2 = join(seedDir, "coverage-new.json");
		const covNamed = join(otherClone, "coverage.json");
		writeFileSync(covNamed, '{"message":"99%"}\n', "utf-8");
		sponsors.publishToBranch([covNamed], "badges", true, otherClone);
		void covPath2;

		// Repo still holds stale remoteSha (shaAfterNoop) and updates sponsors.svg -> lease retry preserves 99% coverage.json!
		writeFileSync(
			wallPath,
			sponsors.renderSponsorsSvg(sponsors.buildDemoSponsors()),
			"utf-8",
		);
		sponsors.publishToBranch(
			[wallPath, ghCard, kofiCard],
			"badges",
			true,
			repo,
			{ alreadySynced: true, remoteSha: shaAfterNoop },
		);

		const mergedCoverage = execFileSync(
			"git",
			["show", "refs/heads/badges:coverage.json"],
			{ cwd: remoteDir, encoding: "utf-8" },
		);
		assert.equal(mergedCoverage, '{"message":"99%"}\n');
	});

	it("supports node24 inputs, GITHUB_EVENT_PATH kofi/dry_run payloads, outputs, and step summaries", async () => {
		const repo = makeTempDir();
		execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
		mkdirSync(join(repo, ".github"), { recursive: true });
		writeFileSync(
			join(repo, ".github", "FUNDING.yml"),
			"github: octocat\nko_fi: octocat\n",
			"utf-8",
		);

		const eventFile = join(repo, "event.json");
		const outFile = join(repo, "github_output.txt");
		const summaryFile = join(repo, "step_summary.md");
		writeFileSync(
			eventFile,
			JSON.stringify({
				inputs: { dry_run: true },
				client_payload: {
					kofi: {
						kofi_transaction_id: "tx-evt-1",
						is_public: true,
						from_name: "Event Supporter (@evtsup)",
						amount: "30.00",
						tier_name: "$25 a month",
						is_subscription_payment: true,
					},
				},
			}),
			"utf-8",
		);

		process.env.GITHUB_ACTIONS = "true";
		process.env.GITHUB_EVENT_NAME = "workflow_dispatch";
		process.env.GITHUB_EVENT_PATH = eventFile;
		process.env.GITHUB_OUTPUT = outFile;
		process.env.GITHUB_STEP_SUMMARY = summaryFile;
		process.env["INPUT_FEATURED-THRESHOLD"] = "20";
		process.env["INPUT_PUSH-TOKEN"] = "ghs_push_only";

		// Empty INPUT_TOKEN falls back to INPUT_PUSH-TOKEN
		assert.equal(sponsors.resolveToken(), "ghs_push_only");
		process.env.INPUT_TOKEN = "ghp_read_user_only";
		assert.equal(sponsors.resolveToken(), "ghp_read_user_only");
		assert.deepEqual(sponsors.resolveGitTokens(), {
			primary: "ghs_push_only",
			fallback: "ghp_read_user_only",
		});

		const svgOut = join(repo, "dist", "sponsors.svg");
		await sponsors.main([
			"--demo",
			"-C",
			repo,
			"--branch",
			"badges",
			"--output",
			svgOut,
		]);

		// Dry-run wrote SVGs, outputs, and summary without creating refs/heads/badges
		assert.ok(readFileSync(svgOut, "utf-8").includes("evtsup"));
		const ghOut = readFileSync(outFile, "utf-8");
		assert.ok(ghOut.includes("dry_run=true"));
		assert.ok(ghOut.includes("sponsors_count=6"));
		assert.ok(ghOut.includes("has_recurring=true"));
		const summary = readFileSync(summaryFile, "utf-8");
		assert.ok(summary.includes("### Dry run: Sponsors SVG"));

		assert.throws(() =>
			execFileSync("git", ["rev-parse", "--verify", "refs/heads/badges"], {
				cwd: repo,
				stdio: "ignore",
			}),
		);
	});

	it("returns 400 on malformed JSON bodies and routes org sponsorship webhooks in worker.mjs", async () => {
		const calls = [];
		const origFetch = globalThis.fetch;
		globalThis.fetch = async (url, init) => {
			calls.push({ url, body: JSON.parse(init.body) });
			return new Response(null, { status: 204 });
		};
		try {
			const env = {
				KOFI_VERIFICATION_TOKEN: "secret-kofi-token",
				SPONSORS_TOKEN: "ghp_test_dispatch",
				GITHUB_WEBHOOK_SECRET: "secret-gh-hmac",
			};

			const badJsonRes = await worker.fetch(
				new Request("https://example.workers.dev/", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: "{not-valid-json",
				}),
				env,
			);
			assert.equal(badJsonRes.status, 400);

			const orgPayload = JSON.stringify({
				action: "created",
				sponsorship: { sponsorable: { login: "kohls-admin" } },
			});
			const sigHex = await hmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, orgPayload);
			const orgRes = await worker.fetch(
				new Request("https://example.workers.dev/", {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-github-event": "sponsorship",
						"x-hub-signature-256": `sha256=${sigHex}`,
					},
					body: orgPayload,
				}),
				env,
			);
			assert.equal(orgRes.status, 200);
			assert.equal(calls.length, 1);
			assert.equal(
				calls[0].url,
				"https://api.github.com/repos/kohls-admin/kohls-admin/dispatches",
			);
		} finally {
			globalThis.fetch = origFetch;
		}
	});

	it("defaults to expressive theme for CTA cards and sponsors wall", () => {
		const demo = sponsors.buildDemoSponsors();
		const wall = sponsors.renderSponsorsSvg(demo);
		assert.equal(wall.isWellFormed(), true);
		assert.ok(wall.includes('width="400"'));
		assert.ok(!wall.includes('class="wall-card"'));
		assert.ok(wall.includes('class="tier-pill"'));
		assert.ok(wall.includes('id="feat-cookie9"'));
		assert.ok(wall.includes('id="std-rect"'));
		assert.ok(wall.includes('<use href="#feat-cookie9"'));
		assert.ok(!wall.includes("<clipPath"), "initials-only wall should emit zero unused clipPaths");
		assert.ok(wall.includes("avatar-ring-featured"));
		assert.ok(wall.includes("#f472b6"));
		assert.ok(!wall.includes("transform-box: fill-box"));

		const bannedTokens = [
			"pill-sheen",
			"transform-box: fill-box",
			"cubic-bezier(0.27, 1.06, 0.18, 1.00)",
			"0.167 8.3%",
		];
		for (const cls of bannedTokens) {
			assert.ok(!wall.includes(cls), `wall should not contain ${cls}`);
		}
		assert.ok(wall.includes("@supports (animation-timing-function: linear(0, 1))"));
		assert.ok(wall.includes("0.144 8.3%"));
		assert.ok(wall.includes("a:active .avatar-in { transform: scale(0.95); }"));
		assert.ok(wall.includes("transition: fill 150ms var(--ef);"));
		assert.ok(wall.includes("f-cw"));
		assert.ok(wall.includes("prefers-reduced-motion: reduce"));

		const expectedPlatformDelays = {
			github: 0,
			kofi: 50,
			opencollective: 100,
			polar: 150,
			patreon: 200,
		};
		for (const platform of Object.keys(expectedPlatformDelays)) {
			const card = sponsors.renderPlatformCardSvg(platform, {
				hasMonthlySponsors: true,
			});
			assert.equal(card.isWellFormed(), true);
			assert.ok(card.includes('width="422" height="90"'));
			assert.ok(card.includes('transform="translate(211, 45)"'));
			assert.ok(card.includes(`--d:${expectedPlatformDelays[platform]}ms`));
			assert.ok(card.includes("A 20 20"));
			assert.ok(card.includes('translate(42, 45)'));
			assert.ok(card.includes('translate(404, 95)'));
			assert.ok(card.includes('height="32" rx="16"'));
			assert.ok(card.includes('class="pill-in"'));
			assert.ok(card.includes("cubic-bezier(0.38, 1.21, 0.22, 1.00)"));
			assert.ok(card.includes("0.144 8.3%"));
			assert.ok(
				card.includes(`cta-slot-${platform} frame-spin-`) ||
					card.includes(`cta-slot-${platform} frame-breathe`),
			);
			assert.ok(!card.includes("stroke-width"));
			assert.ok(!card.includes(`cta-card-stroke-${platform}`));
			assert.ok(card.includes(`class="cta-pill-${platform}"`));
			assert.ok(card.includes("wm-spin-"));
			assert.ok(card.includes("prefers-reduced-motion: reduce"));
			assert.ok(!card.includes('r="6"'), `${platform} should use a real vector icon`);
			for (const cls of bannedTokens) {
				assert.ok(!card.includes(cls), `${platform} card should not contain ${cls}`);
			}
		}

		// Photo avatar wall emits circular clipPath ONLY for featured photo avatars while spinning scalloped badge sits behind it
		const withPhoto = [
			new sponsors.Sponsor({
				...demo[0],
				avatar_data_uri: "data:image/png;base64,iVBORw0KGgo=",
			}),
			demo[1],
		];
		const photoWall = sponsors.renderSponsorsSvg(withPhoto);
		assert.ok(photoWall.includes('<clipPath id="clip-feat-cookie9"><circle '));
		assert.ok(photoWall.includes('preserveAspectRatio="xMidYMid slice"'));
		assert.equal((photoWall.match(/<clipPath /g) || []).length, 1);
	});

	it("defaults split_themes to true and resolves precedence across CLI, env/action inputs, config file, and default", () => {
		const dir = makeTempDir();
		const cfgPath = join(dir, "sponsors.json");
		writeFileSync(cfgPath, JSON.stringify({ split_themes: false }), "utf-8");

		const prevEnv = process.env.SPONSORS_SPLIT_THEMES;
		const prevHyphen = process.env["INPUT_SPLIT-THEMES"];
		const prevUnder = process.env.INPUT_SPLIT_THEMES;
		try {
			delete process.env.SPONSORS_SPLIT_THEMES;
			delete process.env["INPUT_SPLIT-THEMES"];
			delete process.env.INPUT_SPLIT_THEMES;

			assert.equal(sponsors.loadSponsorsConfig(null).split_themes, true);
			assert.equal(sponsors.loadSponsorsConfig(cfgPath).split_themes, false);

			process.env["INPUT_SPLIT-THEMES"] = "true";
			assert.equal(sponsors.loadSponsorsConfig(cfgPath).split_themes, true);

			delete process.env["INPUT_SPLIT-THEMES"];
			process.env.INPUT_SPLIT_THEMES = "true";
			assert.equal(sponsors.loadSponsorsConfig(cfgPath).split_themes, true);

			assert.equal(
				sponsors.loadSponsorsConfig(cfgPath, { splitThemes: false }).split_themes,
				false,
			);

			assert.equal(sponsors.parseCliArgs(["--no-split-themes", "--demo"]).splitThemes, false);
			assert.equal(sponsors.parseCliArgs(["--split-themes", "--demo"]).splitThemes, true);
			assert.equal(sponsors.parseCliArgs(["--demo"]).splitThemes, null);
		} finally {
			if (prevEnv === undefined) delete process.env.SPONSORS_SPLIT_THEMES;
			else process.env.SPONSORS_SPLIT_THEMES = prevEnv;
			if (prevHyphen === undefined) delete process.env["INPUT_SPLIT-THEMES"];
			else process.env["INPUT_SPLIT-THEMES"] = prevHyphen;
			if (prevUnder === undefined) delete process.env.INPUT_SPLIT_THEMES;
			else process.env.INPUT_SPLIT_THEMES = prevUnder;
		}
	});

	it("scales adaptively for 25, 80, and 150 sponsors with <=600ms stagger, shared defs, and <45KB size", () => {
		function makeMixedList(count) {
			const list = [];
			const featCount = Math.max(2, Math.round(count * 0.15));
			const pastCount = Math.max(1, Math.round(count * 0.2));
			const stdCount = count - featCount - pastCount;
			for (let i = 0; i < featCount; i++) {
				list.push(
					new sponsors.Sponsor({
						login: `feat${i}`,
						name: `Featured ${i}`,
						url: `https://github.com/feat${i}`,
						monthly_dollars: 50,
					}),
				);
			}
			for (let i = 0; i < stdCount; i++) {
				list.push(
					new sponsors.Sponsor({
						login: `std${i}`,
						name: `Standard ${i}`,
						url: `https://github.com/std${i}`,
						monthly_dollars: 5,
					}),
				);
			}
			for (let i = 0; i < pastCount; i++) {
				list.push(
					new sponsors.Sponsor({
						login: `past${i}`,
						name: `Past ${i}`,
						url: `https://github.com/past${i}`,
						monthly_dollars: -1,
						is_past: true,
					}),
				);
			}
			return list;
		}

		// Small list (<= 20): expressive canvas <= 520px with labeled standard tier
		const smallWall = sponsors.renderSponsorsSvg(makeMixedList(12));
		const smallW = Number(smallWall.match(/width="(\d+)"/)[1]);
		assert.ok(smallW <= 520, `expected small wall width <= 520, got ${smallW}`);
		assert.ok(smallWall.includes('class="sponsor-login"'));

		// Large lists (25, 80, 150): lower tiers switch to compact avatar-only within <= 560px, featured stays labeled, stagger <= 250ms (+350ms = 600ms)
		for (const count of [25, 80, 150]) {
			const wall = sponsors.renderSponsorsSvg(makeMixedList(count));
			assert.equal(wall.isWellFormed(), true);
			const width = Number(wall.match(/width="(\d+)"/)[1]);
			assert.ok(width <= 560, `count=${count} width ${width} exceeded 560`);
			assert.ok(wall.includes('height="28" rx="14"'), "tier pill uses 28px height / 14px rx");
			assert.ok(wall.includes(".tier-heading { font-size: 12px;"));
			assert.ok(wall.includes(".sponsor-name { font-size: 12px;"));
			assert.ok(wall.includes('class="sponsor-name"'), "featured tier stays labeled");
			assert.ok(!wall.includes('class="sponsor-login"'), "standard tier compacts to avatar-only");
			assert.ok(!wall.includes("<clipPath"), "no unused clipPaths for initials");
			const delays = Array.from(wall.matchAll(/--d:(\d+)ms/g), (m) =>
				Number(m[1]),
			);
			const maxDelay = Math.max(0, ...delays);
			assert.ok(
				maxDelay <= 250,
				`count=${count} max delay ${maxDelay}ms + 350ms exceeds 600ms choreography cap`,
			);
			if (count === 150) {
				const mixedBytes = Buffer.byteLength(wall, "utf-8");
				assert.ok(
					mixedBytes < 45 * 1024,
					`expected 150 mixed sponsors SVG < 45KB, got ${mixedBytes} bytes`,
				);
			}
		}

		// 150 featured sponsors using shared <use> defs slashes Bezier bloat from 410 KB to ~50 KB
		const feat150 = Array.from(
			{ length: 150 },
			(_, i) =>
				new sponsors.Sponsor({
					login: `vip${i}`,
					name: `VIP ${i}`,
					url: `https://github.com/vip${i}`,
					monthly_dollars: 50,
				}),
		);
		const feat150Svg = sponsors.renderSponsorsSvg(feat150);
		assert.ok(
			Buffer.byteLength(feat150Svg, "utf-8") < 55 * 1024,
			`expected 150 featured SVG < 55KB, got ${Buffer.byteLength(feat150Svg, "utf-8")} bytes`,
		);
		assert.equal((feat150Svg.match(/<path id="feat-/g) || []).length, 4);
		assert.ok(feat150Svg.includes('<use href="#feat-cookie9"'));
	});

	it("enforces Camo byte budget with GitHub size step-down, rejects SVG MIME, and paginates OpenCollective", async () => {
		// 1. OpenCollective pagination fetches beyond 100 backers
		const ocOffsets = [];
		const ocList = await sponsors.fetchOpenCollectiveSponsors("big-collective", {
			postGraphqlImpl: async (_q, vars) => {
				ocOffsets.push(vars.offset);
				const count = vars.offset === 0 ? 100 : 15;
				return {
					data: {
						collective: {
							members: {
								nodes: Array.from({ length: count }, (_, i) => ({
									tier: {
										name: "Backer",
										frequency: "MONTHLY",
										amount: { valueInCents: 500 },
									},
									totalDonations: { valueInCents: 500 },
									account: {
										slug: `backer-${vars.offset + i}`,
										name: `Backer ${vars.offset + i}`,
										imageUrl: "",
										socialLinks: [],
									},
								})),
							},
						},
					},
				};
			},
		});
		assert.deepEqual(ocOffsets, [0, 100]);
		assert.equal(ocList.length, 115);

		// 2. Rejects image/svg+xml MIME and oversized avatars (> MAX_AVATAR_BYTES)
		const svgMimeUri = await sponsors.fetchAvatarDataUri(
			"https://example.com/evil.svg",
			128,
			{
				fetchImpl: async () =>
					new Response("<svg onload=alert(1)/>", {
						status: 200,
						headers: { "content-type": "image/svg+xml" },
					}),
			},
		);
		assert.equal(svgMimeUri, "");

		const oversizedUri = await sponsors.fetchAvatarDataUri(
			"https://example.com/huge.png",
			128,
			{
				maxAvatarBytes: 1024,
				fetchImpl: async () =>
					new Response(Buffer.alloc(2048, 0x41), {
						status: 200,
						headers: { "content-type": "image/png" },
					}),
			},
		);
		assert.equal(oversizedUri, "");

		// 3. Total SVG byte budget steps down GitHub avatars (128 -> 96 -> 64) and falls back tail sponsors to initials
		const requestedSizes = [];
		const list = [
			new sponsors.Sponsor({
				login: "vip",
				name: "VIP Sponsor",
				avatar_url: "https://github.com/vip.png",
				url: "https://github.com/vip",
				monthly_dollars: 50,
			}),
			new sponsors.Sponsor({
				login: "std1",
				name: "Standard 1",
				avatar_url: "https://github.com/std1.png",
				url: "https://github.com/std1",
				monthly_dollars: 5,
			}),
			new sponsors.Sponsor({
				login: "past1",
				name: "Past 1",
				avatar_url: "https://github.com/past1.png",
				url: "https://github.com/past1",
				monthly_dollars: -1,
				is_past: true,
			}),
		];
		const populated = await sponsors.populateAvatars(list, {
			maxSvgBytes: 14_000, // Tight budget (~4.5KB for avatars after base overhead)
			fetchImpl: async (url) => {
				const size = Number(new URL(url).searchParams.get("size") || 128);
				requestedSizes.push(size);
				const bytes = size >= 128 ? 4000 : size >= 96 ? 3000 : 1500;
				return new Response(makePngBuffer(bytes, 0x42), {
					status: 200,
					headers: { "content-type": "image/png" },
				});
			},
		});
		assert.ok(requestedSizes.includes(64), "should step down GitHub avatars to 64px");
		assert.ok(populated[0].avatar_data_uri.startsWith("data:image/png;base64,"), "VIP keeps photo");
		assert.equal(populated[2].avatar_data_uri, "", "lowest-priority past sponsor drops to initials");
	});

	it("blocks malicious avatar_data_uri, preserves Intl.Segmenter graphemes, and clamps CJK labels/pills", () => {
		// Malicious data URIs rejected
		assert.equal(
			sponsors.validateDataUri('data:image/png;base64,AAA" onload="alert(1)'),
			"",
		);
		assert.equal(
			sponsors.validateDataUri("data:image/svg+xml;base64,PHN2Zy8+"),
			"",
		);
		assert.equal(sponsors.validateDataUri("javascript:alert(1)"), "");
		assert.ok(
			sponsors.validateDataUri("data:image/webp;base64,UklGRh4AAABXRUJQ"),
		);

		// Intl.Segmenter grapheme initials (flags, ZWJ, combining marks)
		assert.equal(sponsors.firstInitial("🇺🇸 USA"), "🇺🇸");
		assert.equal(sponsors.firstInitial("👨‍👩‍👧‍👦 Family"), "👨‍👩‍👧‍👦");
		assert.equal(sponsors.firstInitial("👩🏽‍💻 Dev"), "👩🏽‍💻");
		assert.equal(sponsors.firstInitial("e\u0301clair"), "E\u0301");

		// CJK & wide Latin visual truncation
		const cjkTrunc = sponsors.truncateLabel("赞助商超长名称测试测试测试", 12);
		assert.ok(cjkTrunc.endsWith("…"));
		assert.ok(sponsors.estimateVisualWidth(cjkTrunc) <= 12.1);
		const wideTrunc = sponsors.truncateLabel("WWWWWWWWWWWWWWWW", 12);
		assert.ok(wideTrunc.endsWith("…"));
		assert.ok(wideTrunc.length <= 10);

		const trickyList = [
			new sponsors.Sponsor({
				login: "evil",
				name: "🇺🇸 Flag Sponsor",
				avatar_data_uri: 'data:image/png;base64,AAA" onload="alert(1)',
				url: "https://github.com/evil",
				monthly_dollars: 50,
			}),
			new sponsors.Sponsor({
				login: "cjkuser",
				name: "赞助商超长名称测试测试测试",
				url: "https://github.com/cjkuser",
				monthly_dollars: 50,
			}),
		];
		const svg = sponsors.renderSponsorsSvg(trickyList, {
			tiers: [
				{
					title: "超级长的自定义赞助商等级标题测试测试测试测试测试测试测试测试测试",
					monthlyDollars: 10,
					preset: "lg",
				},
			],
		});
		assert.equal(svg.isWellFormed(), true);
		assert.ok(!svg.includes("onload="));
		assert.ok(svg.includes(">🇺🇸</text>"));
		// Tier pill stays strictly inside viewBox width
		const vbW = Number(svg.match(/viewBox="0 0 (\d+)/)[1]);
		const pillMatch = svg.match(
			/<rect class="tier-pill" x="([\d.-]+)" y="[\d.-]+" width="(\d+)"/,
		);
		assert.ok(pillMatch);
		const pillX = Number(pillMatch[1]);
		const pillW = Number(pillMatch[2]);
		assert.ok(pillX >= 0 && pillX + pillW <= vbW);
	});

	it("handles custom avatar_size auto-cells, Past-only/custom headings, empty sponsor guard, and left align", () => {
		const validSponsor = new sponsors.Sponsor({
			login: "ada",
			name: "Ada Lovelace",
			url: "https://github.com/ada",
			monthly_dollars: 10,
		});
		const emptySponsor = new sponsors.Sponsor({ login: "", name: "", url: "" });
		const noUrlSponsor = new sponsors.Sponsor({
			login: "nourl",
			name: "No URL",
			url: "",
			monthly_dollars: 10,
		});

		// Custom avatar_size=96 on base preset auto-derives cell_w >= 120 and cell_h >= 126 so labels fit in viewBox
		const customSizeSvg = sponsors.renderSponsorsSvg(
			[validSponsor, emptySponsor, noUrlSponsor],
			{
				tierLabelAlign: "left",
				tiers: [{ title: "Custom Gold", monthlyDollars: 0, preset: "base", avatar_size: 96 }],
			},
		);
		assert.equal(customSizeSvg.isWellFormed(), true);
		assert.ok(customSizeSvg.includes("Custom Gold"), "single custom-named tier must show heading");
		assert.ok(customSizeSvg.includes('x="16.0"'), "left-aligned tier pill starts at padX=16");
		assert.ok(!customSizeSvg.includes('href=""'), "never emits empty href");
		assert.ok(!customSizeSvg.includes("<text></text>"));
		const vbH = Number(customSizeSvg.match(/height="(\d+)"/)[1]);
		assert.ok(vbH >= 150, `expected viewBox height >= 150 for 96px avatar + label, got ${vbH}`);

		// Past-only single tier always renders "Past sponsors" heading
		const pastOnly = [
			new sponsors.Sponsor({
				login: "former",
				name: "Former Backer",
				url: "https://github.com/former",
				monthly_dollars: -1,
				is_past: true,
			}),
		];
		const pastSvg = sponsors.renderSponsorsSvg(pastOnly);
		assert.ok(pastSvg.includes("Past sponsors"));

		// All-empty list returns empty 1x1 SVG
		assert.equal(
			sponsors.renderSponsorsSvg([emptySponsor]),
			sponsors.renderEmptySvg(),
		);
	});

	it("uses borderless M3E colored tonal surfaces, radial washes, tonal medallions, and avoids CTA text/pill overlap across all platforms and modes", () => {
		const expectedTokens = {
			github: {
				light: ["#f8e5ea", "#69546d", "#f7c7d4", "#be185d"],
				dark: ["#261c23", "#ab9fbd", "#4a2c3d", "#f472b6"],
			},
			kofi: {
				light: ["#f7e7e4", "#685764", "#f6cdc4", "#c2361c"],
				dark: ["#271d1e", "#ada1b1", "#4d302c", "#ff8066"],
			},
			opencollective: {
				light: ["#e1e9f9", "#475982", "#bfd3f9", "#1d4ed8"],
				dark: ["#1b1f29", "#92a5c8", "#29374e", "#60a5fa"],
			},
			polar: {
				light: ["#e3e7f8", "#4b5581", "#c4ccf8", "#4338ca"],
				dark: ["#1c1e29", "#96a2c8", "#2e324d", "#818cf8"],
			},
			patreon: {
				light: ["#f7e7e3", "#685762", "#f5ccc1", "#c2410c"],
				dark: ["#261e1c", "#aba4ae", "#4b3326", "#fb923c"],
			},
		};
		for (const [platform, tokens] of Object.entries(expectedTokens)) {
			const lightCard = sponsors.renderPlatformCardSvg(platform, {
				hasMonthlySponsors: false,
				mode: "light",
			});
			const darkCard = sponsors.renderPlatformCardSvg(platform, {
				hasMonthlySponsors: false,
				mode: "dark",
			});
			assert.ok(
				lightCard.includes(`.cta-card-${platform} { fill: ${tokens.light[0]}; }`) &&
					lightCard.includes("#0c0e14") &&
					lightCard.includes(tokens.light[1]) &&
					lightCard.includes(`<radialGradient id="cta-wash-${platform}"`),
				`${platform} light card should use colored tonal surface + wash`,
			);
			assert.ok(
				lightCard.includes(`.cta-slot-${platform} { fill: ${tokens.light[2]}; }`) &&
					lightCard.includes(`.cta-icon-${platform} { fill: ${tokens.light[3]}; }`) &&
					lightCard.includes("fill-opacity: 0.09"),
				`${platform} light card should use borderless tonal medallion`,
			);
			assert.ok(
				darkCard.includes(`.cta-card-${platform} { fill: ${tokens.dark[0]}; }`) &&
					darkCard.includes("#e9eaee") &&
					darkCard.includes(tokens.dark[1]) &&
					darkCard.includes(`<radialGradient id="cta-wash-${platform}"`),
				`${platform} dark card should use colored tonal surface + wash`,
			);
			assert.ok(
				darkCard.includes(`.cta-slot-${platform} { fill: ${tokens.dark[2]}; }`) &&
					darkCard.includes(`.cta-icon-${platform} { fill: ${tokens.dark[3]}; }`) &&
					darkCard.includes("fill-opacity: 0.1"),
				`${platform} dark card should use borderless tonal medallion`,
			);
			assert.ok(!lightCard.includes("stroke:"));
			assert.ok(!darkCard.includes("stroke:"));
			assert.ok(!lightCard.includes("@media (prefers-color-scheme: dark)"));
			assert.ok(!darkCard.includes("@media (prefers-color-scheme: dark)"));
		}

		// Verify title & subtitle estimated right edge never collides with pillX on any platform/state
		for (const hasMonthlySponsors of [false, true]) {
			for (const platform of [
				"github",
				"kofi",
				"opencollective",
				"polar",
				"patreon",
			]) {
				const card = sponsors.renderPlatformCardSvg(platform, {
					hasMonthlySponsors,
				});
				const pillMatch = card.match(
					new RegExp(`<rect class="cta-pill-${platform}" x="([\\d.]+)" y="[\\d.]+" width="(\\d+)"`),
				);
				const titleMatch = card.match(
					/<text class="font cta-title[^"]*" x="([\d.]+)" y="[\d.]+">([^<]+)<\/text>/,
				);
				const subMatch = card.match(
					/<text class="font cta-sub[^"]*" x="([\d.]+)" y="[\d.]+">([^<]+)<\/text>/,
				);
				const pillTextMatch = card.match(
					new RegExp(`<text class="font cta-pill-text-${platform}"[^>]*>([^<]+)<\\/text>`),
				);
				assert.ok(pillMatch && titleMatch && subMatch && pillTextMatch);
				const pillX = Number(pillMatch[1]);
				const pillW = Number(pillMatch[2]);
				const textX = Number(titleMatch[1]);
				assert.equal(textX, 76, `${platform} expressive textX should be 76`);
				assert.equal(pillX + pillW, 402, `${platform} expressive pill right edge should be 402`);
				const unescapeXml = (s) =>
					s
						.replace(/&amp;/g, "&")
						.replace(/&lt;/g, "<")
						.replace(/&gt;/g, ">")
						.replace(/&quot;/g, '"')
						.replace(/&#x27;/g, "'");
				const titleW = sponsors.estimatePixelWidth(
					unescapeXml(titleMatch[2]),
					16,
					true,
				);
				const subW = sponsors.estimatePixelWidth(
					unescapeXml(subMatch[2]),
					12,
					false,
				);
				const pillLabelW = sponsors.estimatePixelWidth(
					unescapeXml(pillTextMatch[1]),
					12,
					true,
				);
				assert.ok(
					textX + titleW <= pillX - 4,
					`${platform}/hasMonthly=${hasMonthlySponsors}: title collides with pill`,
				);
				assert.ok(
					textX + subW <= pillX - 4,
					`${platform}/hasMonthly=${hasMonthlySponsors}: sub collides with pill`,
				);
				assert.ok(
					pillLabelW + 12 <= pillW,
					`${platform}/hasMonthly=${hasMonthlySponsors}: pill text overflows pill`,
				);
			}
		}
	});

	it("emits static -light.svg and -dark.svg files when --split-themes is enabled", async () => {
		const repo = makeTempDir();
		execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
		mkdirSync(join(repo, ".github"), { recursive: true });
		writeFileSync(
			join(repo, ".github", "FUNDING.yml"),
			"github: octocat\nko_fi: octocat\n",
			"utf-8",
		);
		const outDir = join(repo, "out");
		const outSvg = join(outDir, "sponsors.svg");

		await sponsors.main([
			"--demo",
			"--split-themes",
			"-C",
			repo,
			"--output",
			outSvg,
		]);

		const wallAuto = readFileSync(join(outDir, "sponsors.svg"), "utf-8");
		const wallLight = readFileSync(join(outDir, "sponsors-light.svg"), "utf-8");
		const wallDark = readFileSync(join(outDir, "sponsors-dark.svg"), "utf-8");
		const ghLight = readFileSync(
			join(outDir, "sponsor-github-light.svg"),
			"utf-8",
		);
		const ghDark = readFileSync(
			join(outDir, "sponsor-github-dark.svg"),
			"utf-8",
		);
		const kofiLight = readFileSync(
			join(outDir, "sponsor-kofi-light.svg"),
			"utf-8",
		);
		const kofiDark = readFileSync(
			join(outDir, "sponsor-kofi-dark.svg"),
			"utf-8",
		);

		assert.ok(wallAuto.includes("@media (prefers-color-scheme: dark)"));
		assert.ok(!wallLight.includes("@media (prefers-color-scheme: dark)"));
		assert.ok(!wallDark.includes("@media (prefers-color-scheme: dark)"));
		assert.ok(
			wallLight.includes("#ebeff7") &&
				wallLight.includes("#0c0e14") &&
				wallLight.includes("#4a5266") &&
				wallLight.includes("#e3e7f1") &&
				wallLight.includes("#fce2f0") &&
				wallLight.includes("#be185d"),
		);
		assert.ok(!wallLight.includes("stroke:"));
		assert.ok(
			wallDark.includes("#111319") &&
				wallDark.includes("#e9eaee") &&
				wallDark.includes("#969ba6") &&
				wallDark.includes("#171a22") &&
				wallDark.includes("#2c1726") &&
				wallDark.includes("#f472b6"),
		);
		assert.ok(!wallDark.includes("stroke:"));
		assert.ok(wallLight.includes(".tier-pill { fill: #e3e7f1; }"));
		assert.ok(wallDark.includes(".tier-pill { fill: #171a22; }"));

		assert.ok(!ghLight.includes("@media (prefers-color-scheme: dark)"));
		assert.ok(!ghDark.includes("@media (prefers-color-scheme: dark)"));
		assert.ok(ghLight.includes("#f8e5ea") && ghLight.includes("#f7c7d4"));
		assert.ok(ghDark.includes("#261c23") && ghDark.includes("#4a2c3d"));

		assert.ok(kofiLight.includes("#f7e7e4") && kofiLight.includes("#f6cdc4"));
		assert.ok(kofiDark.includes("#271d1e") && kofiDark.includes("#4d302c"));
	});

	it("clamps explicit cols within maxWidth, preserves exact borderless 414x88 (422x90) CTA geometry, and hardens avatar host/SVG checks", async () => {
		// 1. Explicit cols + maxWidth never clips avatars outside viewBox
		const tenSponsors = Array.from(
			{ length: 10 },
			(_, i) =>
				new sponsors.Sponsor({
					login: `u${i}`,
					name: `User ${i}`,
					url: `https://github.com/u${i}`,
					monthly_dollars: 5,
				}),
		);
		const clamped = sponsors.renderSponsorsSvg(tenSponsors, {
			maxWidth: 400,
			tiers: [{ title: "Supporters", monthlyDollars: 0, preset: "base", cols: 10 }],
		});
		assert.ok(clamped.includes('viewBox="0 0 400 '));
		for (const m of clamped.matchAll(/translate\(([-\d.]+),([-\d.]+)\)/g)) {
			const cx = Number(m[1]);
			assert.ok(cx >= 23 && cx <= 377, `avatar cx=${cx} escaped 400px viewBox`);
		}

		// 2. Expressive CTA cards use exact borderless 414x88 (4px side, 1px vertical in 422x90) in BOTH light and dark
		const ghLight = sponsors.renderPlatformCardSvg("github", { mode: "light" });
		const ghDark = sponsors.renderPlatformCardSvg("github", { mode: "dark" });
		assert.ok(ghLight.includes('viewBox="0 0 422 90" width="422" height="90"'));
		assert.ok(ghLight.includes('class="cta-card cta-card-github" d="M 24 1 H 398 A 20 20'));
		assert.ok(!ghLight.includes("cta-card-stroke-github"));
		assert.ok(ghDark.includes('viewBox="0 0 422 90" width="422" height="90"'));
		assert.ok(ghDark.includes('class="cta-card cta-card-github" d="M 24 1 H 398 A 20 20'));
		assert.ok(!ghDark.includes("cta-card-stroke-github"));

		// 3. evilgithubusercontent.com is not treated as GitHub host; spoofed PNG with <!DOCTYPE svg> is rejected
		const fetchedUrls = [];
		const evilRes = await sponsors.fetchAvatarDataUri(
			"https://evilgithubusercontent.com/avatar.png",
			64,
			{
				fetchImpl: async (url) => {
					fetchedUrls.push(url);
					return new Response(
						"<!-- spoof --><!DOCTYPE svg PUBLIC '-//W3C//DTD SVG 1.1//EN'><svg></svg>",
						{
							status: 200,
							headers: { "content-type": "image/png" },
						},
					);
				},
			},
		);
		assert.equal(fetchedUrls[0], "https://evilgithubusercontent.com/avatar.png");
		assert.equal(evilRes, "");

		// 4. Synced M3E shape geometry matches kohltastrophe spec
		const gemD = sponsors.buildM3EShape("gem", 0, 0, 22);
		assert.equal((gemD.match(/ Q /g) || []).length, 7, "gem uses 7-vertex flat-crown silhouette");
		const cookieD = sponsors.buildM3EShape("cookie9", 0, 0, 22);
		assert.ok(cookieD.startsWith("M 0.00 -22.00 "), "cookie9 starts at -PI/2 top peak");
		const archD = sponsors.buildM3EShape("arch", 0, 0, 22);
		assert.ok(archD.includes("A 7.48 7.48"), "arch uses br = r * 0.34");
	});

	it("blocks avatar SSRF, missing MIME, space-padded SVG, oversized streams, and preserves VIP avatar on transient 503", async () => {
		let fetchCalls = 0;
		const ssrfUrls = [
			"http://example.com/avatar.png",
			"https://localhost/avatar.png",
			"https://127.0.0.1/avatar.png",
			"https://169.254.169.254/latest/meta-data/",
			"https://10.0.0.1/avatar.png",
			"https://192.168.1.5/avatar.png",
			"https://172.16.0.1/avatar.png",
			"https://[::1]/avatar.png",
			"https://[::ffff:127.0.0.1]/avatar.png",
		];
		for (const blockedUrl of ssrfUrls) {
			const uri = await sponsors.fetchAvatarDataUri(blockedUrl, 64, {
				fetchImpl: async () => {
					fetchCalls++;
					return new Response(makePngBuffer(), {
						status: 200,
						headers: { "content-type": "image/png" },
					});
				},
			});
			assert.equal(uri, "", `expected blocked SSRF URL: ${blockedUrl}`);
		}
		assert.equal(fetchCalls, 0, "blocked SSRF URLs must not invoke fetch");

		// Redirect to private IP is blocked before fetching target
		const redirectTargets = [];
		const redirectBlocked = await sponsors.fetchAvatarDataUri(
			"https://cdn.example.com/start.png",
			64,
			{
				fetchImpl: async (url) => {
					redirectTargets.push(url);
					return new Response(null, {
						status: 302,
						headers: { location: "https://169.254.169.254/secret" },
					});
				},
			},
		);
		assert.equal(redirectBlocked, "");
		assert.deepEqual(redirectTargets, ["https://cdn.example.com/start.png"]);

		// Missing Content-Type is rejected
		const missingMime = await sponsors.fetchAvatarDataUri(
			"https://cdn.example.com/nomime.png",
			64,
			{
				fetchImpl: async () =>
					new Response(makePngBuffer(), { status: 200, headers: {} }),
			},
		);
		assert.equal(missingMime, "");

		// Space-padded SVG disguised as image/png is rejected via raster magic check
		const paddedSvg = await sponsors.fetchAvatarDataUri(
			"https://cdn.example.com/spoof.png",
			64,
			{
				fetchImpl: async () =>
					new Response(`${" ".repeat(400)}<svg onload="alert(1)"/>`, {
						status: 200,
						headers: { "content-type": "image/png" },
					}),
			},
		);
		assert.equal(paddedSvg, "");

		// Chunked stream exceeding maxAvatarBytes aborts without reading entire stream
		let chunksRead = 0;
		const oversizedStream = new ReadableStream({
			pull(controller) {
				chunksRead++;
				controller.enqueue(chunksRead === 1 ? makePngBuffer(600) : Buffer.alloc(600, 0x41));
				if (chunksRead >= 10) controller.close();
			},
		});
		const streamRes = await sponsors.fetchAvatarDataUri(
			"https://cdn.example.com/chunked.png",
			64,
			{
				maxAvatarBytes: 1000,
				fetchImpl: async () =>
					new Response(oversizedStream, {
						status: 200,
						headers: { "content-type": "image/png" },
					}),
			},
		);
		assert.equal(streamRes, "");
		assert.ok(chunksRead <= 3, `expected early stream abort, read ${chunksRead} chunks`);

		// VIP avatar is NOT wiped when budget step-down hits transient 503
		const vip = new sponsors.Sponsor({
			login: "vip",
			name: "VIP",
			avatar_url: "https://github.com/vip.png",
			url: "https://github.com/vip",
			monthly_dollars: 50,
		});
		const std = new sponsors.Sponsor({
			login: "std",
			name: "Std",
			avatar_url: "https://github.com/std.png",
			url: "https://github.com/std",
			monthly_dollars: 5,
		});
		const populated = await sponsors.populateAvatars([vip, std], {
			maxSvgBytes: 12_000,
			fetchImpl: async (url) => {
				const u = new URL(url);
				const size = Number(u.searchParams.get("size") || 128);
				if (u.pathname.includes("vip") && size < 128) {
					return new Response("busy", { status: 503 });
				}
				return new Response(makePngBuffer(size >= 128 ? 2000 : 1200), {
					status: 200,
					headers: { "content-type": "image/png" },
				});
			},
		});
		assert.ok(
			populated[0].avatar_data_uri.startsWith("data:image/png;base64,"),
			"VIP keeps initial valid avatar URI after transient 503 during step-down",
		);
	});

	it("sanitizes unsafe sponsor.url and override.url protocols in wall SVG", () => {
		const rawSponsors = [
			new sponsors.Sponsor({
				login: "xss1",
				name: "XSS Direct",
				url: "javascript:alert(1)",
				monthly_dollars: 10,
			}),
			new sponsors.Sponsor({
				login: "xss2",
				name: "XSS Data",
				url: "data:text/html,<script>alert(1)</script>",
				monthly_dollars: 10,
			}),
			new sponsors.Sponsor({
				login: "safe",
				name: "Safe Override",
				url: "https://github.com/safe",
				monthly_dollars: 10,
			}),
		];
		const cfg = new sponsors.SponsorsConfig({
			overrides: {
				safe: { url: "javascript:alert(2)" },
			},
		});
		const merged = sponsors.mergeSponsors(rawSponsors, { config: cfg });
		assert.equal(
			merged.find((s) => s.login === "safe")?.url,
			"",
			"unsafe override.url must be cleared",
		);
		const svg = sponsors.renderSponsorsSvg(merged);
		assert.equal(svg.includes("javascript:"), false);
		assert.equal(svg.includes("data:text/html"), false);
		assert.equal(svg.includes("<a "), false, "unsafe URLs must render as <g> without <a>");
	});

	it("respects empty INPUT_BRANCH in Action mode and avoids shadowing sponsors.json via action.yml defaults", () => {
		process.env.GITHUB_ACTIONS = "true";
		process.env.INPUT_TOKEN = "ghp_action_test";
		process.env.INPUT_BRANCH = "";
		process.env.INPUT_PUSH = "true";
		const parsed = sponsors.parseCliArgs([]);
		assert.equal(parsed.branch, "");
		assert.equal(parsed.push, false);

		// Empty action inputs do not shadow .github/sponsors.json split_themes/include_past
		const dir = makeTempDir();
		const cfgPath = join(dir, "sponsors.json");
		writeFileSync(
			cfgPath,
			JSON.stringify({
				split_themes: false,
				include_past: true,
			}),
			"utf-8",
		);
		process.env["INPUT_SPLIT-THEMES"] = "";
		process.env.INPUT_SPLIT_THEMES = "";
		process.env["INPUT_INCLUDE-PAST"] = "";
		const cfg = sponsors.loadSponsorsConfig(cfgPath);
		assert.equal(cfg.split_themes, false);
		assert.equal(cfg.include_past, true);

		// Verify action.yml leaves split-themes default empty (so sponsors.json is not shadowed) and uses kebab-case
		const actionYml = readFileSync(join(REPO_ROOT, "action.yml"), "utf-8");
		assert.match(actionYml, /split-themes:[\s\S]*?default:\s*""/);
		assert.equal(actionYml.includes("split_themes:"), false);
		assert.equal(actionYml.includes("  theme:"), false);
	});

	it("validates git branch names and matches exact remote refs in git.mjs", () => {
		const remoteDir = makeTempDir();
		const workDir = makeTempDir();
		execFileSync("git", ["init", "--bare", remoteDir]);
		execFileSync("git", ["init", "-b", "main", workDir]);
		execFileSync("git", ["config", "user.name", "Test"], { cwd: workDir });
		execFileSync("git", ["config", "user.email", "test@example.com"], {
			cwd: workDir,
		});
		execFileSync("git", ["remote", "add", "origin", remoteDir], {
			cwd: workDir,
		});
		writeFileSync(join(workDir, "README.md"), "hi\n");
		execFileSync("git", ["add", "README.md"], { cwd: workDir });
		execFileSync("git", ["commit", "-m", "init"], { cwd: workDir });
		execFileSync("git", ["push", "-u", "origin", "main"], { cwd: workDir });

		// Reject option-injection and invalid ref names
		for (const badBranch of ["--upload-pack=evil", "bad..branch", "bad*glob", "has space"]) {
			assert.throws(
				() => sponsors.syncBranchRef(badBranch, workDir),
				/Invalid git branch name/,
			);
			assert.throws(
				() => sponsors.readBranchFile(badBranch, "sponsors.json", workDir),
				/Invalid git branch name/,
			);
		}

		// Remote has refs/heads/foo/badges only — syncing "badges" must NOT match it
		execFileSync("git", ["push", "origin", "HEAD:refs/heads/foo/badges"], {
			cwd: workDir,
		});
		const syncedSha = sponsors.syncBranchRef("badges", workDir, {
			fetchRemote: true,
		});
		assert.equal(syncedSha, null, "tail-matching foo/badges must not match badges");
	});

	it("throws on GraphQL HTTP errors and OpenCollective GraphQL errors", async () => {
		await assert.rejects(
			() =>
				sponsors.postGraphql("query { viewer { login } }", {}, "tok", {
					fetchImpl: async () =>
						new Response(JSON.stringify({ message: "Bad credentials" }), {
							status: 401,
							headers: { "content-type": "application/json" },
						}),
				}),
			/GraphQL HTTP 401: Bad credentials/,
		);

		await assert.rejects(
			() =>
				sponsors.fetchOpenCollectiveSponsors("my-collective", {
					postGraphqlImpl: async () => ({
						errors: [{ message: "Collective not found" }],
					}),
				}),
			/OpenCollective GraphQL error/,
		);

		await assert.rejects(
			() =>
				sponsors.fetchOpenCollectiveSponsors("my-collective", {
					fetchImpl: async () =>
						new Response("Service Unavailable", { status: 503 }),
				}),
			/GraphQL HTTP 503/,
		);
	});

	it("preserves active Ko-fi tier and amount when merging with a past GitHub sponsor", () => {
		const pastGh = new sponsors.Sponsor({
			login: "alice",
			name: "Alice",
			url: "https://github.com/alice",
			monthly_dollars: -1,
			is_one_time: false,
			is_past: true,
			platform: "github",
		});
		const activeKofi = new sponsors.Sponsor({
			login: "alice",
			name: "Alice",
			url: "https://github.com/alice",
			monthly_dollars: 25,
			is_one_time: false,
			is_past: false,
			platform: "kofi",
		});
		const merged = sponsors.mergeSponsors([pastGh], [activeKofi]);
		assert.equal(merged.length, 1);
		assert.equal(merged[0].is_past, false);
		assert.equal(merged[0].monthly_dollars, 25);
		assert.equal(merged[0].is_one_time, false);
		assert.equal(merged[0].tier_unknown, false);
	});

	it("safely handles fractional cols and max_svg_bytes, lone UTF-16 surrogates, 0/1 sponsor walls, and --opencollective CTA", async () => {
		// Fractional max_svg_bytes falls back to DEFAULT_MAX_SVG_BYTES instead of 0
		const cfg = new sponsors.SponsorsConfig({ max_svg_bytes: 0.5 });
		assert.equal(cfg.max_svg_bytes, sponsors.DEFAULT_MAX_SVG_BYTES);

		// Fractional cols (0.5) never produces 0 cols or Infinity rows
		const one = [
			new sponsors.Sponsor({
				login: "solo",
				name: "Solo",
				url: "https://github.com/solo",
				monthly_dollars: 10,
			}),
		];
		const fracSvg = sponsors.renderSponsorsSvg(one, {
			tiers: [{ title: "Supporters", monthlyDollars: 0, preset: "base", cols: 0.5 }],
		});
		assert.ok(fracSvg.includes("<svg "));
		assert.ok(fracSvg.includes("solo"));

		// Direct renderTierSection with fractional cols clamps to 1
		const [, body] = sponsors.renderTierSection(one, {
			startY: 10,
			width: 400,
			avatarSize: 46,
			cellW: 78,
			cellH: 74,
			cols: 0.5,
			featured: false,
			heading: null,
			clipPrefix: "t0",
		});
		assert.ok(body.join("\n").includes("solo"));

		// Unpaired UTF-16 surrogates are sanitized to well-formed XML
		const escaped = sponsors.escapeXml("bad\uD800pair\uDFFF&<>");
		assert.equal(escaped.isWellFormed(), true);
		assert.ok(escaped.includes("&amp;&lt;&gt;"));

		// 0 and 1 sponsor expressive wall rendering
		const emptyWall = sponsors.renderSponsorsSvg([], { theme: "expressive" });
		assert.ok(emptyWall.includes('viewBox="0 0 1 1"'));
		const singleWall = sponsors.renderSponsorsSvg(one, { theme: "expressive" });
		assert.ok(singleWall.includes("solo"));
		assert.ok(singleWall.includes('class="tile"'));

		// --opencollective CLI flag emits sponsor-opencollective.svg even without FUNDING.yml entry
		const dir = makeTempDir();
		const outSvg = join(dir, "out", "sponsors.svg");
		const code = await sponsors.main([
			"--demo",
			"--opencollective",
			"my-collective",
			"-C",
			dir,
			"-o",
			outSvg,
		]);
		assert.equal(code, 0);
		assert.equal(
			existsSync(join(dir, "out", "sponsor-opencollective.svg")),
			true,
			"expected sponsor-opencollective.svg when --opencollective is provided",
		);
	});

	it("renders standalone clickable wall attributes, color-scheme, and hover rules without painting a background", () => {
		const mixed = [
			new sponsors.Sponsor({
				login: "linked",
				name: "Linked Sponsor",
				url: "https://github.com/linked",
				monthly_dollars: 15,
			}),
			new sponsors.Sponsor({
				login: "unlinked",
				name: "Unlinked Sponsor",
				url: "",
				monthly_dollars: 5,
			}),
		];

		const autoSvg = sponsors.renderSponsorsSvg(mixed, { mode: "auto" });
		const lightSvg = sponsors.renderSponsorsSvg(mixed, { mode: "light" });
		const darkSvg = sponsors.renderSponsorsSvg(mixed, { mode: "dark" });
		const classicSvg = sponsors.renderSponsorsSvg(mixed, {
			theme: "classic",
			mode: "auto",
		});

		assert.ok(
			autoSvg.includes('<a href="https://github.com/linked" target="_blank"'),
		);
		assert.ok(!autoSvg.includes('href=""'));
		assert.equal((autoSvg.match(/<a href="/g) || []).length, 1);
		assert.ok(autoSvg.includes(":root { color-scheme: light dark; }"));
		assert.ok(lightSvg.includes(":root { color-scheme: light; }"));
		assert.ok(darkSvg.includes(":root { color-scheme: dark; }"));
		assert.ok(autoSvg.includes("a:is(:hover,:focus-visible) .avatar-in"));
		assert.ok(autoSvg.includes("a:focus-visible"));
		assert.ok(autoSvg.includes("backwards"));
		assert.ok(classicSvg.includes(":root { color-scheme: light dark; }"));
		assert.ok(classicSvg.includes("a:is(:hover,:focus-visible) .sponsor-login"));
		assert.ok(!autoSvg.includes('<rect x="0" y="0" width="100%"'));
	});

	it("links Ko-fi identities via overrides shorthand (name & sha256), allows generic HTTPS override URLs, and resolves manual entries + date expiration", async () => {
		const dir = makeTempDir();
		const cfgPath = join(dir, "config.json");
		const statePath = join(dir, "state.json");
		const emailHash = createHash("sha256").update("mia@example.org").digest("hex");

		// Config with GitHub string shorthand, sha256 disambiguator, generic external HTTPS override, and manual date-based entry
		writeFileSync(
			cfgPath,
			JSON.stringify(
				{
					overrides: {
						mia: "github:MiaGobble",
						[`sha256:${emailHash}`]: { github: "MiaGobble", name: "Mia" },
						indiedev: {
							name: "Indie Dev",
							url: "https://indiedev.example.com/profile",
							avatar_url: "https://cdn.example.com/indie.png",
						},
					},
					sponsors: [
						{
							github: "MiaGobble",
							name: "Mia",
							platform: "kofi",
							monthly_dollars: 5,
							is_one_time: true,
							date: "2026-12-06",
						},
						{
							github: "octocat",
							platform: "kofi",
							monthly_dollars: 10,
							is_one_time: false,
						},
						{
							login: "indiedev",
							platform: "kofi",
							monthly_dollars: 15,
							is_one_time: false,
						},
					],
				},
				null,
				2,
			),
			"utf-8",
		);
		const cfg = sponsors.loadSponsorsConfig(cfgPath);
		assert.deepEqual(cfg.overrides.mia, { github: "MiaGobble" });
		assert.equal(cfg.overrides.indiedev.url, "https://indiedev.example.com/profile");

		// Within 35-day window: MiaGobble, octocat, and generic external HTTPS indiedev all load
		const withinWindow = await sponsors.loadExtraSponsors(cfgPath, "", {
			now: new Date("2026-12-20T00:00:00Z"),
			config: cfg,
			fetchAvatars: false,
		});
		const miaManual = withinWindow.find((s) => s.login === "MiaGobble");
		assert.ok(miaManual, "MiaGobble manual shorthand should load");
		assert.equal(miaManual.name, "Mia");
		assert.equal(miaManual.url, "https://github.com/MiaGobble");
		assert.equal(miaManual.avatar_url, "https://github.com/MiaGobble.png?size=160");
		assert.equal(miaManual.monthly_dollars, 5);
		assert.equal(miaManual.is_one_time, true);

		const indie = withinWindow.find((s) => s.login === "indiedev");
		assert.ok(indie, "generic external HTTPS override should preserve custom url and avatar_url");
		assert.equal(indie.name, "Indie Dev");
		assert.equal(indie.url, "https://indiedev.example.com/profile");
		assert.equal(indie.avatar_url, "https://cdn.example.com/indie.png");

		const octo = withinWindow.find((s) => s.login === "octocat");
		assert.ok(octo, "permanent manual entry without date should load");
		assert.equal(octo.name, "octocat");
		assert.equal(octo.url, "https://github.com/octocat");
		assert.equal(octo.avatar_url, "https://github.com/octocat.png?size=160");

		// Past 35-day window (2026-12-06 + 35d = 2027-01-10): Mia expires, permanent octocat remains
		const afterWindow = await sponsors.loadExtraSponsors(cfgPath, "", {
			now: new Date("2027-01-11T00:00:00Z"),
			config: cfg,
			fetchAvatars: false,
		});
		assert.equal(afterWindow.find((s) => s.login === "MiaGobble"), undefined);
		assert.ok(afterWindow.find((s) => s.login === "octocat"));

		// Webhook ingest applies name override automatically without @handle in Ko-fi payload
		writeFileSync(statePath, '{"sponsors":[]}\n', "utf-8");
		const ingested = await sponsors.ingestKofiPayload(
			{
				kofi_transaction_id: "tx-mia-1",
				timestamp: "2026-12-07T01:00:00Z",
				from_name: "Mia",
				message: "Thanks!",
				amount: "5.00",
				currency: "USD",
				is_public: true,
				is_subscription_payment: false,
			},
			statePath,
			{ now: new Date("2026-12-07T01:00:00Z"), networkLookup: false, config: cfg },
		);
		assert.equal(ingested, true);
		const stateDoc = JSON.parse(readFileSync(statePath, "utf-8"));
		assert.equal(stateDoc.sponsors.length, 1);
		assert.equal(stateDoc.sponsors[0].login, "MiaGobble");
		assert.equal(stateDoc.sponsors[0].name, "Mia");
		assert.equal(stateDoc.sponsors[0].url, "https://github.com/MiaGobble");
		assert.equal(stateDoc.sponsors[0].avatar_url, "https://github.com/MiaGobble.png?size=160");

		// Anonymous Ko-fi payload still resolves when sha256:<email_sha256> matches an explicit override
		const shaStatePath = join(dir, "sha-state.json");
		writeFileSync(shaStatePath, '{"sponsors":[]}\n', "utf-8");
		const shaIngested = await sponsors.ingestKofiPayload(
			{
				kofi_transaction_id: "tx-mia-sha",
				timestamp: "2026-12-07T02:00:00Z",
				from_name: "Someone",
				message: "",
				amount: "5.00",
				currency: "USD",
				is_public: true,
				email_sha256: emailHash,
			},
			shaStatePath,
			{ now: new Date("2026-12-07T02:00:00Z"), networkLookup: false, config: cfg },
		);
		assert.equal(shaIngested, true);
		const shaDoc = JSON.parse(readFileSync(shaStatePath, "utf-8"));
		assert.equal(shaDoc.sponsors[0].login, "MiaGobble");
		assert.equal(shaDoc.sponsors[0].name, "Mia");

		// Pre-dedup merge: unlinked Ko-fi "Mia" ($5/mo) merges with GitHub "MiaGobble" ($10/mo) -> single $15/mo tile
		const merged = sponsors.mergeSponsors(
			[
				new sponsors.Sponsor({
					login: "MiaGobble",
					name: "Mia Gobble",
					url: "https://github.com/MiaGobble",
					avatar_url: "https://github.com/MiaGobble.png",
					monthly_dollars: 10,
					is_one_time: false,
					platform: "github",
				}),
			],
			[
				new sponsors.Sponsor({
					login: "Mia",
					name: "Mia",
					url: "https://ko-fi.com/kohltastrophe",
					monthly_dollars: 5,
					is_one_time: false,
					platform: "kofi",
				}),
			],
			{ config: cfg },
		);
		assert.equal(merged.length, 1);
		assert.equal(merged[0].login, "MiaGobble");
		assert.equal(merged[0].monthly_dollars, 15);
		assert.equal(merged[0].url, "https://github.com/MiaGobble");

		// Excluding the resolved GitHub login excludes the linked Ko-fi record too
		const excludedCfg = new sponsors.SponsorsConfig({
			overrides: { mia: "github:MiaGobble" },
			exclude: ["MiaGobble"],
		});
		const afterExclude = sponsors.mergeSponsors(
			[new sponsors.Sponsor({ login: "Mia", name: "Mia", url: "https://ko-fi.com/kohltastrophe", monthly_dollars: 5, platform: "kofi" })],
			{ config: excludedCfg },
		);
		assert.equal(afterExclude.length, 0);
	});

	it("emits non-PII diagnostic logs from worker.mjs without leaking email, message, or tokens", async () => {
		const logs = [];
		const origInfo = console.info;
		console.info = (...args) => logs.push(args.join(" "));
		try {
			const privForm = new URLSearchParams({
				data: JSON.stringify({
					verification_token: "super-secret-kofi-token",
					from_name: "Private Person",
					email: "secret.user@example.org",
					message: "my private note",
					amount: "5.00",
					currency: "USD",
					is_public: false,
					type: "Donation",
				}),
			});
			const res = await worker.fetch(
				new Request("https://worker.example.dev/", {
					method: "POST",
					headers: { "content-type": "application/x-www-form-urlencoded" },
					body: privForm.toString(),
				}),
				{ KOFI_VERIFICATION_TOKEN: "super-secret-kofi-token" },
			);
			assert.equal(res.status, 200);
			assert.deepEqual(await res.json(), { ok: true, skipped: "private" });
			assert.equal(logs.length, 1);
			const parsedLog = JSON.parse(logs[0]);
			assert.equal(parsedLog.kind, "kofi");
			assert.equal(parsedLog.status, "skipped_private");
			assert.equal(logs[0].includes("secret.user@example.org"), false);
			assert.equal(logs[0].includes("my private note"), false);
			assert.equal(logs[0].includes("Private Person"), false);
			assert.equal(logs[0].includes("super-secret-kofi-token"), false);
		} finally {
			console.info = origInfo;
		}
	});

	it("matches CTA cards to configured platforms, generates Job Summary embed snippets, and validates sponsors.schema.json", async () => {
		// Platform selection: GitHub-only does not emit stray sponsor-kofi card
		assert.deepEqual(
			sponsors.resolveCardPlatforms({ fundingPlatforms: [], login: "alice" }),
			["github"],
		);
		assert.deepEqual(
			sponsors.resolveCardPlatforms({ fundingPlatforms: ["github", "ko_fi"], login: "kohltastrophe", kofi: "kohltastrophe" }),
			["github", "kofi"],
		);
		assert.deepEqual(
			sponsors.resolveCardPlatforms({ fundingPlatforms: ["open_collective"], login: "alice", opencollective: "my-org" }),
			["opencollective"],
		);
		assert.deepEqual(
			sponsors.resolveCardPlatforms({ fundingPlatforms: [], login: "alice", demo: true }),
			["github", "kofi"],
		);

		// Embed snippet generation (splitThemes true vs false)
		const picSnippet = sponsors.buildEmbedSnippet({
			repo: "alice/alice",
			branch: "badges",
			splitThemes: true,
			platforms: ["github", "kofi"],
			login: "alice",
			kofi: "alicekofi",
		});
		assert.ok(picSnippet.includes("sponsor-github-dark.svg"));
		assert.ok(picSnippet.includes("sponsor-kofi-light.svg"));
		assert.ok(picSnippet.includes("https://ko-fi.com/alicekofi"));
		assert.ok(picSnippet.includes("sponsors-dark.svg"));

		const imgSnippet = sponsors.buildEmbedSnippet({
			repo: "alice/alice",
			branch: "badges",
			splitThemes: false,
			platforms: ["github"],
			login: "alice",
		});
		assert.equal(imgSnippet.includes("<picture>"), false);
		assert.ok(imgSnippet.includes("sponsor-github.svg"));
		assert.equal(imgSnippet.includes("sponsor-kofi"), false);

		// End-to-end Job Summary includes README embed snippet
		const dir = makeTempDir();
		const summaryFile = join(dir, "summary.md");
		const outPath = join(dir, "sponsors.svg");
		const prevSummary = process.env.GITHUB_STEP_SUMMARY;
		const prevRepo = process.env.GITHUB_REPOSITORY;
		process.env.GITHUB_STEP_SUMMARY = summaryFile;
		process.env.GITHUB_REPOSITORY = "alice/alice";
		try {
			const code = await sponsors.main(["--demo", "--branch", "badges", "--dry-run", "-o", outPath, "-C", dir]);
			assert.equal(code, 0);
			const summary = readFileSync(summaryFile, "utf-8");
			assert.ok(summary.includes("README embed snippet"));
			assert.ok(summary.includes("https://raw.githubusercontent.com/alice/alice/badges/sponsors-dark.svg"));
		} finally {
			if (prevSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY;
			else process.env.GITHUB_STEP_SUMMARY = prevSummary;
			if (prevRepo === undefined) delete process.env.GITHUB_REPOSITORY;
			else process.env.GITHUB_REPOSITORY = prevRepo;
		}

		// sponsors.schema.json parses cleanly and documents core config keys
		const schema = JSON.parse(readFileSync(join(REPO_ROOT, "sponsors.schema.json"), "utf-8"));
		assert.equal(schema.type, "object");
		for (const key of ["split_themes", "featured_threshold", "active_window_days", "overrides", "tiers", "sponsors"]) {
			assert.ok(Object.hasOwn(schema.properties, key), `schema missing property ${key}`);
		}
	});
});
