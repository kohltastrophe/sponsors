import {
	appendFileSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { populateAvatars } from "./avatars.mjs";
import {
	DEFAULT_EXTRA_PATH,
	DEFAULT_FUNDING_PATH,
	getInput,
	loadSponsorsConfig,
	normalizePlatform,
} from "./config.mjs";
import { loadFundingDefaults } from "./funding.mjs";
import { publishToBranch, readBranchFile, syncBranchRef } from "./git.mjs";
import {
	ingestKofiPayload,
	kofiProfileUrl,
	loadExtraSponsors,
	pruneExtraSponsorsFile,
} from "./kofi.mjs";
import {
	buildDemoSponsors,
	hasRecurringSponsors,
	mergeSponsors,
} from "./merge.mjs";
import {
	fetchOpenCollectiveSponsors,
	fetchSponsors,
	resolveToken,
} from "./providers.mjs";
import { renderPlatformCardSvg } from "./svg-cards.mjs";
import { renderSponsorsSvg } from "./svg-wall.mjs";

const THEME_MODES_AUTO = Object.freeze(["auto"]);
const THEME_MODES_SPLIT = Object.freeze(["auto", "light", "dark"]);

const USAGE_TEXT = [
	"usage: sponsors [options]",
	"",
	"options:",
	"  --login <user>               GitHub user or organization login override",
	"  --kofi <handle>              Ko-fi handle or URL override",
	"  --opencollective <slug>      OpenCollective collective slug override",
	"  -o, --output <path>          Output SVG path (default: sponsors.svg)",
	"  --config, --extra <path>     Optional JSON config/sponsors file (default: .github/sponsors.json)",
	"  --featured-threshold <usd>   Monthly dollar threshold for Featured sponsors (default: 25)",
	"  --active-window-days <days>  Rolling active window in days for Ko-fi state (default: 35)",
	"  --exclude <logins>           Comma-separated logins to exclude",
	"  --include-past               Include past/inactive GitHub sponsors",
	"  --theme <expressive|classic> SVG theme preset (default: expressive)",
	"  --split-themes               Also write static -light.svg and -dark.svg variants",
	"  --ingest-kofi <json|@file>   Ko-fi webhook payload JSON or @filepath to ingest",
	"  --branch <name>              Orphan Git branch to update (e.g. badges)",
	"  --push / --no-push           Force-push updated orphan branch to origin",
	"  --dry-run                    Render SVGs and preview state without updating refs or pushing",
	"  --demo                       Render demo sponsors offline without API calls",
	"  -C, --working-directory <d>  Repository root directory",
	"  -h, --help                   Show this help message",
].join("\n");

function readGithubEventPayload() {
	const eventPath = process.env.GITHUB_EVENT_PATH;
	if (!eventPath || !existsSync(eventPath)) return undefined;
	let parsed;
	try {
		parsed = JSON.parse(readFileSync(eventPath, "utf-8"));
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		process.stderr.write(
			`warning: failed to parse GITHUB_EVENT_PATH (${eventPath}): ${msg}\n`,
		);
	}
	return parsed;
}

const CLI_OPTIONS = Object.freeze({
	help: { type: "boolean", short: "h" },
	login: { type: "string" },
	kofi: { type: "string" },
	opencollective: { type: "string" },
	output: { type: "string", short: "o" },
	extra: { type: "string" },
	config: { type: "string" },
	"featured-threshold": { type: "string" },
	"active-window-days": { type: "string" },
	exclude: { type: "string" },
	"include-past": { type: "boolean" },
	theme: { type: "string" },
	"split-themes": { type: "boolean" },
	"ingest-kofi": { type: "string" },
	branch: { type: "string" },
	push: { type: "boolean" },
	"no-push": { type: "boolean" },
	"dry-run": { type: "boolean" },
	demo: { type: "boolean" },
	ci: { type: "boolean" },
	"working-directory": { type: "string", short: "C" },
});

function resolveDryRun(cliDryRun) {
	if (cliDryRun === true) return true;
	const raw = getInput("dry-run").toLowerCase();
	if (raw === "true" || raw === "1") return true;
	if (raw === "false" || raw === "0") return false;
	if (process.env.GITHUB_EVENT_NAME === "workflow_dispatch") {
		const dispatchVal = readGithubEventPayload()?.inputs?.dry_run;
		if (dispatchVal === true || dispatchVal === "true") return true;
	}
	return false;
}

function resolveActionAndBranch(values) {
	const hasBranchInput = Object.hasOwn(process.env, "INPUT_BRANCH");
	const hasActionInputs = Boolean(
		hasBranchInput ||
			getInput("branch") ||
			getInput("token") ||
			getInput("push-token") ||
			getInput("output"),
	);
	const actionMode = Boolean(
		values.ci || (process.env.GITHUB_ACTIONS === "true" && hasActionInputs),
	);
	const dryRun = resolveDryRun(values["dry-run"]);
	const defaultBranch = hasBranchInput
		? getInput("branch")
		: actionMode
			? "badges"
			: "";
	const branch = values.branch ?? defaultBranch;
	const inputPush = getInput("push").toLowerCase();
	const defaultPush = inputPush ? inputPush === "true" : actionMode;
	const pushRequested =
		values.push !== undefined
			? Boolean(values.push)
			: defaultPush && process.env.GITHUB_EVENT_NAME !== "pull_request";
	const push = Boolean(branch) && !dryRun && !values["no-push"] && pushRequested;
	const defaultOutput = actionMode
		? join(process.env.RUNNER_TEMP || tmpdir(), "sponsors", "sponsors.svg")
		: "sponsors.svg";
	return { dryRun, branch, push, defaultOutput };
}

export function parseCliArgs(
	argv = process.argv.slice(2),
	{ defaultGh = "", defaultKofi = "", defaultOc = "" } = {},
) {
	const { values } = parseArgs({
		args: argv,
		allowPositionals: false,
		strict: true,
		options: CLI_OPTIONS,
	});

	const { dryRun, branch, push, defaultOutput } =
		resolveActionAndBranch(values);
	const rawExclude = values.exclude ?? getInput("exclude");
	const featuredRaw = values["featured-threshold"];
	const windowRaw = values["active-window-days"];

	return {
		help: Boolean(values.help),
		login: values.login ?? defaultGh,
		kofi: values.kofi ?? defaultKofi,
		opencollective: values.opencollective ?? defaultOc,
		output: values.output || getInput("output") || defaultOutput,
		extra:
			values.config || values.extra || getInput("config") || DEFAULT_EXTRA_PATH,
		featuredThreshold: featuredRaw !== undefined ? Number(featuredRaw) : null,
		activeWindowDays: windowRaw !== undefined ? Number(windowRaw) : null,
		exclude: rawExclude ? rawExclude.split(",") : null,
		includePast: values["include-past"] ?? null,
		theme: values.theme || "",
		splitThemes: values["split-themes"] ?? null,
		ingestKofi: values["ingest-kofi"] || "",
		branch,
		push,
		dryRun,
		demo: Boolean(values.demo),
		ci: Boolean(values.ci),
		workingDirectory:
			values["working-directory"] || getInput("working-directory") || ".",
	};
}

function writeActionReport({
	sponsors,
	hasMonthly,
	outPath,
	wallPaths,
	cardPaths,
	branch,
	push,
	dryRun,
}) {
	const outFile = process.env.GITHUB_OUTPUT;
	if (outFile) {
		const entries = {
			sponsors_count: sponsors.length,
			has_recurring: hasMonthly,
			dry_run: dryRun,
			svg_path: outPath,
			cards: cardPaths.join(","),
		};
		const lines = Object.entries(entries).map(([key, value]) => {
			const strVal = String(value ?? "");
			if (/[\r\n]/.test(key) || /[\r\n]/.test(strVal)) {
				throw new Error(`Invalid newline in GitHub output "${key}"`);
			}
			return `${key}=${strVal}`;
		});
		appendFileSync(outFile, `${lines.join("\n")}\n`, "utf-8");
	}

	const summaryPath = process.env.GITHUB_STEP_SUMMARY;
	if (!summaryPath) return;
	const heading = dryRun
		? "### Dry run: Sponsors SVG"
		: "### Sponsors SVG updated";
	const files = [...wallPaths, ...cardPaths]
		.map((p) => `\`${basename(p)}\``)
		.join(", ");
	const targetLine = branch
		? `- **Target branch:** \`${branch}\`${dryRun ? " *(dry-run, not updated)*" : push ? " *(pushed to origin)*" : " *(local ref only)*"}`
		: "- **Target branch:** *(none — local files only)*";
	const md = [
		heading,
		"",
		`- **Public sponsors:** ${sponsors.length}`,
		`- **Recurring active:** ${hasMonthly ? "yes" : "no"}`,
		`- **Generated SVGs:** ${files}`,
		targetLine,
		"",
	].join("\n");
	appendFileSync(summaryPath, md, "utf-8");
}

function prepareBranchOrLocalState({
	args,
	workDir,
	tmpDir,
	extraPath,
	defaultKofiUrl,
	cfg,
}) {
	if (args.branch) {
		const remoteSha = syncBranchRef(args.branch, workDir, {
			fetchRemote: args.push || process.env.GITHUB_ACTIONS === "true",
		});
		const branchStatePath = join(tmpDir, "sponsors.json");
		const existingBranchJson = readBranchFile(
			args.branch,
			"sponsors.json",
			workDir,
		);
		writeFileSync(
			branchStatePath,
			existingBranchJson !== null
				? existingBranchJson
				: '{\n  "sponsors": []\n}\n',
			"utf-8",
		);
		pruneExtraSponsorsFile(branchStatePath, { defaultKofiUrl, config: cfg });
		return { statePath: branchStatePath, remoteSha };
	}

	if (args.dryRun) {
		const dryStatePath = join(tmpDir, "sponsors.json");
		if (existsSync(extraPath)) {
			copyFileSync(extraPath, dryStatePath);
			pruneExtraSponsorsFile(dryStatePath, { defaultKofiUrl, config: cfg });
		}
		return { statePath: dryStatePath, remoteSha: null };
	}

	if (existsSync(extraPath)) {
		pruneExtraSponsorsFile(extraPath, { defaultKofiUrl, config: cfg });
	}
	return { statePath: null, remoteSha: null };
}

function resolveRawKofiPayload(args) {
	const direct = (
		args.ingestKofi ||
		getInput("kofi-payload") ||
		process.env.KOFI_WEBHOOK_PAYLOAD ||
		""
	).trim();
	if (direct && direct !== "null") {
		const text = direct.startsWith("@")
			? readFileSync(direct.slice(1), "utf-8")
			: direct;
		return JSON.parse(text);
	}
	const eventKofi = readGithubEventPayload()?.client_payload?.kofi;
	if (eventKofi && typeof eventKofi === "object") {
		return eventKofi;
	}
	return null;
}

function writeWallSvgs(outPath, sponsors, cfg) {
	const modes = cfg.split_themes ? THEME_MODES_SPLIT : THEME_MODES_AUTO;
	const written = [];
	for (const mode of modes) {
		const targetPath =
			mode === "auto"
				? outPath
				: /\.svg$/i.test(outPath)
					? outPath.replace(/\.svg$/i, `-${mode}.svg`)
					: `${outPath}-${mode}.svg`;
		writeFileSync(
			targetPath,
			renderSponsorsSvg(sponsors, {
				featuredThreshold: cfg.featured_threshold,
				tiers: cfg.tiers,
				theme: cfg.theme,
				mode,
				tierLabelAlign: cfg.tier_label_align,
				maxWidth: cfg.max_width,
			}),
			"utf-8",
		);
		written.push(targetPath);
	}
	return written;
}

function writePlatformCardSvgs(
	outDir,
	platforms,
	hasMonthly,
	theme,
	splitThemes = false,
) {
	const cardPlatforms = ["github", "kofi"];
	for (const p of platforms || []) {
		const norm = normalizePlatform(p);
		if (
			["opencollective", "polar", "patreon"].includes(norm) &&
			!cardPlatforms.includes(norm)
		) {
			cardPlatforms.push(norm);
		}
	}
	const modes = splitThemes ? THEME_MODES_SPLIT : THEME_MODES_AUTO;
	const written = [];
	for (const platform of cardPlatforms) {
		for (const mode of modes) {
			const fileName =
				mode === "auto"
					? `sponsor-${platform}.svg`
					: `sponsor-${platform}-${mode}.svg`;
			const cardPath = join(outDir, fileName);
			writeFileSync(
				cardPath,
				renderPlatformCardSvg(platform, {
					hasMonthlySponsors: hasMonthly,
					theme,
					mode,
				}),
				"utf-8",
			);
			written.push(cardPath);
		}
	}
	return written;
}

async function collectAllSponsors({
	args,
	extraPath,
	statePath,
	defaultKofiUrl,
	cfg,
}) {
	const extraPaths =
		args.dryRun && !args.branch
			? [statePath]
			: [extraPath, ...(statePath ? [statePath] : [])];
	const [extraSponsors, baseSponsors, ocSponsors] = await Promise.all([
		loadExtraSponsors(null, null, {
			extraPaths,
			defaultKofiUrl,
			config: cfg,
			fetchAvatars: false,
		}),
		args.demo
			? buildDemoSponsors()
			: fetchSponsors(args.login, resolveToken(), {
					featuredThreshold: cfg.featured_threshold,
					includePast: cfg.include_past,
					fetchAvatars: false,
				}),
		!args.demo && args.opencollective
			? fetchOpenCollectiveSponsors(args.opencollective, {
					featuredThreshold: cfg.featured_threshold,
					fetchAvatars: false,
				})
			: [],
	]);
	const merged = mergeSponsors(baseSponsors, ocSponsors, extraSponsors, {
		config: cfg,
	});
	return args.demo
		? merged
		: populateAvatars(merged, {
				featuredThreshold: cfg.featured_threshold,
				tiers: cfg.tiers,
				maxSvgBytes: cfg.max_svg_bytes,
			});
}

function resolveCliContext(argv) {
	const preWorkDir = resolve(
		getInput("working-directory") || process.cwd(),
	);
	const initialFunding = loadFundingDefaults(
		join(preWorkDir, DEFAULT_FUNDING_PATH),
		preWorkDir,
	);
	const parsed = parseCliArgs(argv, {
		defaultGh: initialFunding.github,
		defaultKofi: initialFunding.kofi,
		defaultOc: initialFunding.open_collective,
	});
	if (parsed.help) return { help: true };

	const workDir = resolve(parsed.workingDirectory);
	const fundingDefaults =
		workDir === preWorkDir
			? initialFunding
			: loadFundingDefaults(join(workDir, DEFAULT_FUNDING_PATH), workDir);
	const args =
		workDir === preWorkDir
			? parsed
			: parseCliArgs(argv, {
					defaultGh: fundingDefaults.github,
					defaultKofi: fundingDefaults.kofi,
					defaultOc: fundingDefaults.open_collective,
				});

	const defaultKofiUrl = kofiProfileUrl(args.kofi);
	const extraPath = resolve(workDir, args.extra);
	const cfg = loadSponsorsConfig(extraPath, {
		featuredThreshold: args.featuredThreshold,
		activeWindowDays: args.activeWindowDays,
		exclude: args.exclude,
		includePast: args.includePast,
		theme: args.theme || null,
		splitThemes: args.splitThemes,
	});
	const outPath = resolve(workDir, args.output);
	const outDir = dirname(outPath);
	mkdirSync(outDir, { recursive: true });
	return {
		help: false,
		workDir,
		fundingDefaults,
		args,
		defaultKofiUrl,
		extraPath,
		cfg,
		outPath,
		outDir,
	};
}

export async function main(argv = process.argv.slice(2)) {
	const ctx = resolveCliContext(argv);
	if (ctx.help) {
		process.stdout.write(`${USAGE_TEXT}\n`);
		return 0;
	}
	const {
		workDir,
		fundingDefaults,
		args,
		defaultKofiUrl,
		extraPath,
		cfg,
		outPath,
		outDir,
	} = ctx;

	const tmpDir = mkdtempSync(join(tmpdir(), "sponsors-"));
	try {
		const { statePath, remoteSha } = prepareBranchOrLocalState({
			args,
			workDir,
			tmpDir,
			extraPath,
			defaultKofiUrl,
			cfg,
		});
		const kofiPayload = resolveRawKofiPayload(args);
		if (kofiPayload && typeof kofiPayload === "object") {
			await ingestKofiPayload(kofiPayload, statePath || extraPath, {
				defaultKofiUrl,
				config: cfg,
			});
		}
		const sponsors = await collectAllSponsors({
			args,
			extraPath,
			statePath,
			defaultKofiUrl,
			cfg,
		});
		const hasMonthly = hasRecurringSponsors(sponsors);
		const wallPaths = writeWallSvgs(outPath, sponsors, cfg);
		const cardPlatforms = [
			...new Set([
				...fundingDefaults.platforms,
				...(args.opencollective ? ["opencollective"] : []),
			]),
		];
		const cardPaths = writePlatformCardSvgs(
			outDir,
			cardPlatforms,
			hasMonthly,
			cfg.theme,
			cfg.split_themes,
		);
		const allWritten = [...wallPaths, ...cardPaths];
		process.stdout.write(
			`Wrote ${allWritten.join(", ")} (${sponsors.length} public sponsor(s), recurring=${hasMonthly}${args.dryRun ? ", dry-run=true" : ""})\n`,
		);
		if (args.branch && statePath && !args.dryRun) {
			publishToBranch(
				[...wallPaths, ...cardPaths, statePath],
				args.branch,
				args.push,
				workDir,
				{ alreadySynced: true, remoteSha },
			);
		}
		writeActionReport({
			sponsors,
			hasMonthly,
			outPath,
			wallPaths,
			cardPaths,
			branch: args.branch,
			push: args.push,
			dryRun: args.dryRun,
		});
	} finally {
		rmSync(tmpDir, { recursive: true, force: true });
	}
	return 0;
}
