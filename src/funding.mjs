import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DEFAULT_FUNDING_PATH, getInput } from "./config.mjs";

function detectGitHubOwnerFromGit(repoDir = process.cwd()) {
	try {
		const stdout = execFileSync("git", ["remote", "get-url", "origin"], {
			cwd: repoDir,
			timeout: 10000,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
		const match = stdout.match(/github\.com[:/]([^/\s]+)\//i);
		if (match) return match[1].trim();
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
	return "";
}

function recordFundingEntry(result, key, val) {
	if (!val || !(key in result) || result[key]) return;
	result[key] = val;
	if (!result.platforms.includes(key)) {
		result.platforms.push(key);
	}
}

export function parseFundingFile(fundingPath) {
	const result = {
		github: "",
		ko_fi: "",
		open_collective: "",
		polar: "",
		patreon: "",
		buy_me_a_coffee: "",
		liberapay: "",
		platforms: [],
	};
	if (!fundingPath || !existsSync(fundingPath)) {
		return result;
	}

	let currentKey = "";
	for (const rawLine of readFileSync(fundingPath, "utf-8").split(/\r?\n/)) {
		const line = rawLine.split("#", 1)[0].trim();
		if (!line) continue;

		if (line.startsWith("-") && currentKey) {
			const itemVal = line
				.slice(1)
				.trim()
				.replace(/^['"]|['"]$/g, "");
			recordFundingEntry(result, currentKey, itemVal);
			continue;
		}

		const colonIdx = line.indexOf(":");
		if (colonIdx === -1) continue;
		const key = line.slice(0, colonIdx).trim().toLowerCase();
		const rawVal = line.slice(colonIdx + 1).trim();
		currentKey = key;
		if (!rawVal) continue;

		const val = rawVal
			.replace(/^\[|\]$/g, "")
			.split(",", 1)[0]
			.trim()
			.replace(/^['"]|['"]$/g, "");
		recordFundingEntry(result, key, val);
	}
	return result;
}

export function loadFundingDefaults(
	fundingPath = DEFAULT_FUNDING_PATH,
	repoDir = null,
) {
	const envGh = (process.env.GITHUB_LOGIN || getInput("login")).trim();
	const envKofi = (process.env.KOFI_HANDLE || getInput("kofi")).trim();
	const envOc = (
		process.env.OPENCOLLECTIVE_SLUG || getInput("opencollective")
	).trim();

	let envOwner = (process.env.GITHUB_REPOSITORY_OWNER || "").trim();
	if (!envOwner) {
		const repoEnv = (process.env.GITHUB_REPOSITORY || "").trim();
		if (repoEnv.includes("/")) {
			envOwner = repoEnv.split("/", 1)[0].trim();
		}
	}

	const parsed = parseFundingFile(fundingPath);
	const resolvedDir =
		repoDir || (fundingPath ? dirname(dirname(resolve(fundingPath))) : ".");
	const resolvedGh =
		envGh ||
		parsed.github ||
		detectGitHubOwnerFromGit(resolvedDir) ||
		envOwner;
	const resolvedKofi = envKofi || parsed.ko_fi || resolvedGh;
	const resolvedOc = envOc || parsed.open_collective || "";

	const tuple = [resolvedGh, resolvedKofi];
	tuple.github = resolvedGh;
	tuple.kofi = resolvedKofi;
	tuple.open_collective = resolvedOc;
	tuple.polar = parsed.polar;
	tuple.patreon = parsed.patreon;
	tuple.platforms = parsed.platforms;
	return tuple;
}
