import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { populateAvatars } from "./avatars.mjs";
import { DEFAULT_EXTRA_PATH, DEFAULT_FUNDING_PATH, getInput, loadSponsorsConfig, normalizePlatform } from "./config.mjs";
import { loadFundingDefaults } from "./funding.mjs";
import { publishToBranch, readBranchFile, syncBranchRef } from "./git.mjs";
import { ingestKofiPayload, kofiProfileUrl, loadExtraSponsors, pruneExtraSponsorsFile } from "./kofi.mjs";
import { buildDemoSponsors, hasRecurringSponsors, mergeSponsors } from "./merge.mjs";
import { fetchOpenCollectiveSponsors, fetchSponsors, resolveToken } from "./providers.mjs";
import { renderPlatformCardSvg } from "./svg-cards.mjs";
import { renderSponsorsSvg } from "./svg-wall.mjs";

const USAGE_TEXT = `usage: sponsors [options]

options:
  --login <user>               GitHub user or organization login override
  --kofi <handle>              Ko-fi handle or URL override
  --opencollective <slug>      OpenCollective collective slug override
  -o, --output <path>          Output SVG path (default: sponsors.svg)
  --config, --extra <path>     Optional JSON config/sponsors file (default: .github/sponsors.json)
  --featured-threshold <usd>   Monthly dollar threshold for Featured sponsors (default: 25)
  --active-window-days <days>  Rolling active window in days for Ko-fi state (default: 35)
  --exclude <logins>           Comma-separated logins to exclude
  --include-past               Include past/inactive GitHub sponsors
  --split-themes / --no-split-themes
                               Write static -light.svg and -dark.svg variants (default: enabled)
  --ingest-kofi <json|@file>   Ko-fi webhook payload JSON or @filepath to ingest
  --branch <name>              Orphan Git branch to update (e.g. badges)
  --push / --no-push           Force-push updated orphan branch to origin
  --dry-run                    Render SVGs and preview state without updating refs or pushing
  --demo                       Render demo sponsors offline without API calls
  -C, --working-directory <d>  Repository root directory
  -h, --help                   Show this help message`;

const SHORT_FLAGS = { help: "h", output: "o", "working-directory": "C" };
const optEntry = (type) => (k) => [k, { type, ...(SHORT_FLAGS[k] ? { short: SHORT_FLAGS[k] } : {}) }];
const CLI_OPTIONS = Object.freeze(Object.fromEntries([
	..."login kofi opencollective output extra config featured-threshold active-window-days exclude ingest-kofi branch working-directory"
		.split(" ").map(optEntry("string")),
	..."help include-past split-themes no-split-themes push no-push dry-run demo ci".split(" ").map(optEntry("boolean")),
]));

function readGithubEventPayload() {
	const eventPath = process.env.GITHUB_EVENT_PATH;
	if (!eventPath || !existsSync(eventPath)) return undefined;
	try {
		return JSON.parse(readFileSync(eventPath, "utf-8"));
	} catch (err) {
		process.stderr.write(`warning: failed to parse GITHUB_EVENT_PATH (${eventPath}): ${err?.message || err}\n`);
		return undefined;
	}
}

function resolveDryRun(cliDryRun) {
	if (cliDryRun === true) return true;
	const raw = getInput("dry-run").toLowerCase();
	if (raw === "true" || raw === "1") return true;
	if (raw === "false" || raw === "0") return false;
	if (process.env.GITHUB_EVENT_NAME === "workflow_dispatch") {
		const val = readGithubEventPayload()?.inputs?.dry_run;
		return val === true || val === "true";
	}
	return false;
}

export function parseCliArgs(argv = process.argv.slice(2), { defaultGh = "", defaultKofi = "", defaultOc = "" } = {}) {
	const { values } = parseArgs({ args: argv, allowPositionals: false, strict: true, options: CLI_OPTIONS });
	const hasBranchInput = Object.hasOwn(process.env, "INPUT_BRANCH");
	const actionMode = Boolean(
		values.ci || (process.env.GITHUB_ACTIONS === "true" && (
			hasBranchInput || getInput("branch") || getInput("token") || getInput("push-token") || getInput("output")
		)),
	);
	const dryRun = resolveDryRun(values["dry-run"]);
	const branch = values.branch ?? (hasBranchInput ? getInput("branch") : actionMode ? "badges" : "");
	const inputPush = getInput("push").toLowerCase();
	const defaultPush = inputPush ? inputPush === "true" : actionMode;
	const pushRequested =
		values.push !== undefined ? Boolean(values.push) : defaultPush && process.env.GITHUB_EVENT_NAME !== "pull_request";
	const defaultOutput = actionMode ? join(process.env.RUNNER_TEMP || tmpdir(), "sponsors", "sponsors.svg") : "sponsors.svg";
	const rawExclude = values.exclude ?? getInput("exclude");

	return {
		help: Boolean(values.help),
		login: values.login ?? defaultGh,
		kofi: values.kofi ?? defaultKofi,
		opencollective: values.opencollective ?? defaultOc,
		output: values.output || getInput("output") || defaultOutput,
		extra: values.config || values.extra || getInput("config") || DEFAULT_EXTRA_PATH,
		featuredThreshold: values["featured-threshold"] !== undefined ? Number(values["featured-threshold"]) : null,
		activeWindowDays: values["active-window-days"] !== undefined ? Number(values["active-window-days"]) : null,
		exclude: rawExclude ? rawExclude.split(",") : null,
		includePast: values["include-past"] ?? null,
		splitThemes: values["no-split-themes"] ? false : (values["split-themes"] ?? null),
		explicitLogin: Boolean(values.login || getInput("login")),
		ingestKofi: values["ingest-kofi"] || "",
		branch,
		push: Boolean(branch) && !dryRun && !values["no-push"] && pushRequested,
		dryRun,
		demo: Boolean(values.demo),
		ci: Boolean(values.ci),
		workingDirectory: values["working-directory"] || getInput("working-directory") || ".",
	};
}

const SUPPORTED_CARD_PLATFORMS = new Set(["github", "kofi", "opencollective", "polar", "patreon"]);

const PLATFORM_META = Object.freeze({
	github: { alt: "GitHub Sponsors", url: ({ login }) => `https://github.com/sponsors/${encodeURIComponent(login || "your-username")}` },
	kofi: { alt: "Ko-fi", url: ({ kofi }) => kofiProfileUrl(kofi) },
	opencollective: { alt: "OpenCollective", url: ({ opencollective }) => `https://opencollective.com/${encodeURIComponent(opencollective || "your-collective")}` },
	polar: { alt: "Polar", url: ({ login }) => `https://polar.sh/${encodeURIComponent(login || "your-username")}` },
	patreon: { alt: "Patreon", url: ({ login }) => `https://patreon.com/${encodeURIComponent(login || "your-username")}` },
});

export function resolveCardPlatforms({ fundingPlatforms = [], login = "", kofi = "", opencollective = "", explicitLogin = false, demo = false } = {}) {
	const ordered = [];
	const add = (raw) => {
		const p = normalizePlatform(raw);
		if (SUPPORTED_CARD_PLATFORMS.has(p) && !ordered.includes(p)) ordered.push(p);
	};
	const fromFunding = (fundingPlatforms || []).map(normalizePlatform).filter((p) => SUPPORTED_CARD_PLATFORMS.has(p));
	if (fromFunding.length) {
		for (const p of fromFunding) add(p);
		if (explicitLogin) add("github");
	} else if (login || demo) {
		add("github");
	}
	if (kofi || demo) add("kofi");
	if (opencollective) add("opencollective");
	return ordered.length ? ordered : ["github"];
}

export function buildEmbedSnippet({ repo = "", branch = "badges", splitThemes = true, platforms = ["github"], login = "", kofi = "", opencollective = "" } = {}) {
	const cleanRepo = String(repo || (login ? `${login}/${login}` : "")).trim();
	const cleanBranch = String(branch || "").trim();
	if (!cleanRepo || !cleanBranch) return "";
	const rawBase = `https://raw.githubusercontent.com/${cleanRepo}/${cleanBranch}`;
	const imgTag = (name, alt, widthAttr = "") => {
		const w = widthAttr ? ` width="${widthAttr}"` : "";
		return splitThemes
			? `<picture><source media="(prefers-color-scheme: dark)" srcset="${rawBase}/${name}-dark.svg" /><img src="${rawBase}/${name}-light.svg" alt="${alt}"${w} /></picture>`
			: `<img src="${rawBase}/${name}.svg" alt="${alt}"${w} />`;
	};
	const ctx = { login, kofi, opencollective };
	const cardsHtml = platforms
		.filter((p) => Object.hasOwn(PLATFORM_META, p))
		.map((p) => `<a href="${PLATFORM_META[p].url(ctx)}">${imgTag(`sponsor-${p}`, PLATFORM_META[p].alt, "390")}</a>`)
		.join("");
	const primaryHref = PLATFORM_META[platforms[0]]?.url(ctx) || PLATFORM_META.github.url(ctx);
	return [
		`<p align="center">\n  ${cardsHtml}\n</p>`,
		`<p align="center">\n  <a href="${primaryHref}">${imgTag("sponsors", "Sponsors")}</a>\n</p>`,
	].join("\n\n");
}

function writeActionReport(info) {
	if (process.env.GITHUB_OUTPUT) {
		const entries = {
			sponsors_count: info.sponsors.length, has_recurring: info.hasMonthly,
			dry_run: info.dryRun, svg_path: info.outPath, cards: info.cardPaths.join(","),
		};
		const lines = Object.entries(entries).map(([k, v]) => {
			const s = String(v ?? "");
			if (/[\r\n]/.test(k) || /[\r\n]/.test(s)) throw new Error(`Invalid newline in GitHub output "${k}"`);
			return `${k}=${s}`;
		});
		appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`, "utf-8");
	}
	if (!process.env.GITHUB_STEP_SUMMARY) return;
	const files = [...info.wallPaths, ...info.cardPaths].map((p) => `\`${basename(p)}\``).join(", ");
	const target = info.branch
		? `\`${info.branch}\`${info.dryRun ? " *(dry-run, not updated)*" : info.push ? " *(pushed to origin)*" : " *(local ref only)*"}`
		: "*(none, local files only)*";
	const snippet = buildEmbedSnippet({
		repo: process.env.GITHUB_REPOSITORY || "",
		branch: info.branch,
		splitThemes: info.splitThemes,
		platforms: info.cardPlatforms,
		login: info.login,
		kofi: info.kofi,
		opencollective: info.opencollective,
	});
	const embedBlock = snippet ? `\n<details>\n<summary>README embed snippet</summary>\n\n\`\`\`html\n${snippet}\n\`\`\`\n\n</details>\n` : "";
	appendFileSync(
		process.env.GITHUB_STEP_SUMMARY,
		`${info.dryRun ? "### Dry run: Sponsors SVG" : "### Sponsors SVG updated"}\n\n- **Public sponsors:** ${info.sponsors.length}\n- **Recurring active:** ${info.hasMonthly ? "yes" : "no"}\n- **Generated SVGs:** ${files}\n- **Target branch:** ${target}\n${embedBlock}`,
		"utf-8",
	);
}

function prepareState({ args, workDir, tmpDir, extraPath, defaultKofiUrl, cfg }) {
	if (args.branch) {
		const remoteSha = syncBranchRef(args.branch, workDir, { fetchRemote: args.push || process.env.GITHUB_ACTIONS === "true" });
		const statePath = join(tmpDir, "sponsors.json");
		writeFileSync(statePath, readBranchFile(args.branch, "sponsors.json", workDir) ?? '{\n  "sponsors": []\n}\n', "utf-8");
		pruneExtraSponsorsFile(statePath, { defaultKofiUrl, config: cfg });
		return { statePath, remoteSha };
	}
	if (args.dryRun) {
		const statePath = join(tmpDir, "sponsors.json");
		if (existsSync(extraPath)) {
			copyFileSync(extraPath, statePath);
			pruneExtraSponsorsFile(statePath, { defaultKofiUrl, config: cfg });
		}
		return { statePath, remoteSha: null };
	}
	if (existsSync(extraPath)) pruneExtraSponsorsFile(extraPath, { defaultKofiUrl, config: cfg });
	return { statePath: null, remoteSha: null };
}

function resolveRawKofiPayload(args) {
	const direct = (args.ingestKofi || getInput("kofi-payload") || process.env.KOFI_WEBHOOK_PAYLOAD || "").trim();
	if (direct && direct !== "null") return JSON.parse(direct.startsWith("@") ? readFileSync(direct.slice(1), "utf-8") : direct);
	const eventKofi = readGithubEventPayload()?.client_payload?.kofi;
	return eventKofi && typeof eventKofi === "object" ? eventKofi : null;
}

function writeModeVariants(splitThemes, targetForMode, renderForMode) {
	return (splitThemes ? ["auto", "light", "dark"] : ["auto"]).map((mode) => {
		const path = targetForMode(mode);
		writeFileSync(path, renderForMode(mode), "utf-8");
		return path;
	});
}

function writeGeneratedSvgs({ outPath, outDir, sponsors, cfg, cardPlatforms, hasMonthly }) {
	const wallPaths = writeModeVariants(
		cfg.split_themes,
		(mode) => (mode === "auto" ? outPath : /\.svg$/i.test(outPath) ? outPath.replace(/\.svg$/i, `-${mode}.svg`) : `${outPath}-${mode}.svg`),
		(mode) => renderSponsorsSvg(sponsors, {
			featuredThreshold: cfg.featured_threshold, tiers: cfg.tiers, mode,
			tierLabelAlign: cfg.tier_label_align, maxWidth: cfg.max_width,
		}),
	);
	const cardPaths = cardPlatforms.flatMap((platform) =>
		writeModeVariants(
			cfg.split_themes,
			(mode) => join(outDir, mode === "auto" ? `sponsor-${platform}.svg` : `sponsor-${platform}-${mode}.svg`),
			(mode) => renderPlatformCardSvg(platform, { hasMonthlySponsors: hasMonthly, mode }),
		),
	);
	return { wallPaths, cardPaths };
}

async function collectSponsors({ args, extraPath, statePath, defaultKofiUrl, cfg }) {
	const extraPaths = args.dryRun && !args.branch ? [statePath] : [extraPath, ...(statePath ? [statePath] : [])];
	const [extraSponsors, baseSponsors, ocSponsors] = await Promise.all([
		loadExtraSponsors(null, null, { extraPaths, defaultKofiUrl, config: cfg, fetchAvatars: false }),
		args.demo
			? buildDemoSponsors()
			: fetchSponsors(args.login, resolveToken(), { featuredThreshold: cfg.featured_threshold, includePast: cfg.include_past, fetchAvatars: false }),
		!args.demo && args.opencollective
			? fetchOpenCollectiveSponsors(args.opencollective, { featuredThreshold: cfg.featured_threshold, fetchAvatars: false })
			: [],
	]);
	const merged = mergeSponsors(baseSponsors, ocSponsors, extraSponsors, { config: cfg });
	return args.demo ? merged : populateAvatars(merged, { featuredThreshold: cfg.featured_threshold, tiers: cfg.tiers, maxSvgBytes: cfg.max_svg_bytes });
}

export async function main(argv = process.argv.slice(2)) {
	const preDir = resolve(getInput("working-directory") || process.cwd());
	const initFunding = loadFundingDefaults(join(preDir, DEFAULT_FUNDING_PATH), preDir);
	let args = parseCliArgs(argv, { defaultGh: initFunding.github, defaultKofi: initFunding.kofi, defaultOc: initFunding.open_collective });
	if (args.help) {
		process.stdout.write(`${USAGE_TEXT}\n`);
		return 0;
	}
	const workDir = resolve(args.workingDirectory);
	const funding = workDir === preDir ? initFunding : loadFundingDefaults(join(workDir, DEFAULT_FUNDING_PATH), workDir);
	if (workDir !== preDir) {
		args = parseCliArgs(argv, { defaultGh: funding.github, defaultKofi: funding.kofi, defaultOc: funding.open_collective });
	}
	const defaultKofiUrl = kofiProfileUrl(args.kofi);
	const extraPath = resolve(workDir, args.extra);
	const cfg = loadSponsorsConfig(extraPath, {
		featuredThreshold: args.featuredThreshold, activeWindowDays: args.activeWindowDays,
		exclude: args.exclude, includePast: args.includePast, splitThemes: args.splitThemes,
	});
	const outPath = resolve(workDir, args.output);
	const outDir = dirname(outPath);
	mkdirSync(outDir, { recursive: true });

	const tmpDir = mkdtempSync(join(tmpdir(), "sponsors-"));
	try {
		const { statePath, remoteSha } = prepareState({ args, workDir, tmpDir, extraPath, defaultKofiUrl, cfg });
		const kofiPayload = resolveRawKofiPayload(args);
		if (kofiPayload && typeof kofiPayload === "object") {
			await ingestKofiPayload(kofiPayload, statePath || extraPath, { defaultKofiUrl, config: cfg });
		}
		const sponsors = await collectSponsors({ args, extraPath, statePath, defaultKofiUrl, cfg });
		const hasMonthly = hasRecurringSponsors(sponsors);
		const cardPlatforms = resolveCardPlatforms({
			fundingPlatforms: funding.platforms,
			login: args.login,
			kofi: args.kofi,
			opencollective: args.opencollective,
			explicitLogin: args.explicitLogin,
			demo: args.demo,
		});
		const { wallPaths, cardPaths } = writeGeneratedSvgs({ outPath, outDir, sponsors, cfg, cardPlatforms, hasMonthly });
		process.stdout.write(
			`Wrote ${[...wallPaths, ...cardPaths].join(", ")} (${sponsors.length} public sponsor(s), recurring=${hasMonthly}${args.dryRun ? ", dry-run=true" : ""})\n`,
		);
		if (args.branch && statePath && !args.dryRun) {
			publishToBranch([...wallPaths, ...cardPaths, statePath], args.branch, args.push, workDir, { alreadySynced: true, remoteSha });
		}
		writeActionReport({
			sponsors, hasMonthly, outPath, wallPaths, cardPaths, cardPlatforms,
			splitThemes: cfg.split_themes, branch: args.branch, push: args.push, dryRun: args.dryRun,
			login: args.login, kofi: args.kofi, opencollective: args.opencollective,
		});
	} finally {
		rmSync(tmpDir, { recursive: true, force: true });
	}
	return 0;
}
