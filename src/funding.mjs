import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DEFAULT_FUNDING_PATH, getInput } from "./config.mjs";

const FUNDING_KEYS = [
	"github", "ko_fi", "open_collective", "polar", "patreon", "buy_me_a_coffee", "liberapay",
];

function detectGitHubOwnerFromGit(repoDir = process.cwd()) {
	try {
		const stdout = execFileSync("git", ["remote", "get-url", "origin"], {
			cwd: repoDir, timeout: 10000, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"],
		}).trim();
		return stdout.match(/github\.com[:/]([^/\s]+)\//i)?.[1]?.trim() || "";
	} catch (err) {
		if (err?.code === "ENOENT" || err?.code === "ETIMEDOUT" || typeof err?.status === "number") {
			return "";
		}
		throw err;
	}
}

export function parseFundingFile(fundingPath) {
	const result = Object.fromEntries(FUNDING_KEYS.map((k) => [k, ""]));
	result.platforms = [];
	if (!fundingPath || !existsSync(fundingPath)) return result;

	const record = (key, val) => {
		if (!val || !(key in result) || result[key]) return;
		result[key] = val;
		if (!result.platforms.includes(key)) result.platforms.push(key);
	};

	let currentKey = "";
	for (const rawLine of readFileSync(fundingPath, "utf-8").split(/\r?\n/)) {
		const line = rawLine.split("#", 1)[0].trim();
		if (!line) continue;
		if (line.startsWith("-") && currentKey) {
			record(currentKey, line.slice(1).trim().replace(/^['"]|['"]$/g, ""));
			continue;
		}
		const colonIdx = line.indexOf(":");
		if (colonIdx === -1) continue;
		currentKey = line.slice(0, colonIdx).trim().toLowerCase();
		const rawVal = line.slice(colonIdx + 1).trim();
		if (!rawVal) continue;
		record(
			currentKey,
			rawVal.replace(/^\[|\]$/g, "").split(",", 1)[0].trim().replace(/^['"]|['"]$/g, ""),
		);
	}
	return result;
}

export function loadFundingDefaults(fundingPath = DEFAULT_FUNDING_PATH, repoDir = null) {
	const envGh = (process.env.GITHUB_LOGIN || getInput("login")).trim();
	const envKofi = (process.env.KOFI_HANDLE || getInput("kofi")).trim();
	const envOc = (process.env.OPENCOLLECTIVE_SLUG || getInput("opencollective")).trim();
	const repoEnv = (process.env.GITHUB_REPOSITORY || "").trim();
	const envOwner =
		(process.env.GITHUB_REPOSITORY_OWNER || "").trim() ||
		(repoEnv.includes("/") ? repoEnv.split("/", 1)[0].trim() : "");

	const parsed = parseFundingFile(fundingPath);
	const resolvedDir = repoDir || (fundingPath ? dirname(dirname(resolve(fundingPath))) : ".");
	const github = envGh || parsed.github || detectGitHubOwnerFromGit(resolvedDir) || envOwner;
	const kofi = envKofi || parsed.ko_fi || github;

	return Object.assign([github, kofi], {
		github,
		kofi,
		open_collective: envOc || parsed.open_collective || "",
		polar: parsed.polar,
		patreon: parsed.patreon,
		platforms: parsed.platforms,
	});
}
