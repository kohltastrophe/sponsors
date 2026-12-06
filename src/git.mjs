import { spawnSync } from "node:child_process";
import { getInput } from "./config.mjs";

const GENERATED_CARD_FILE_RE =
	/^(?:sponsor-(?:github|kofi|opencollective|polar|patreon)(?:-(?:light|dark))?|sponsors-(?:light|dark))\.svg$/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejects control characters in git branch names
const UNSAFE_BRANCH_RE = /[\x00-\x1F\x7F\s~^:?*[\]\\]/;

const baseName = (p) => p.split(/[\\/]/).pop();

function validateBranchName(branch, repoDir) {
	const clean = typeof branch === "string" ? branch.trim() : "";
	if (
		!clean ||
		clean !== branch ||
		/^[-/]|[/ .]$|\.\.|\/\/|@\{/.test(clean) ||
		UNSAFE_BRANCH_RE.test(clean) ||
		runGit(["check-ref-format", "--branch", clean], repoDir, { check: false }).returncode !== 0
	) {
		throw new Error(`Invalid git branch name: ${String(branch)}`);
	}
	return clean;
}

export function resolveGitTokens(explicitPushToken, explicitApiToken) {
	const pick = (list, exclude = "") =>
		list.map((t) => (t || "").trim()).find((t) => t && t !== exclude) || "";
	const primary = pick([
		explicitPushToken, getInput("push-token"), process.env.GITHUB_TOKEN, process.env.GITHUB_ACTION_TOKEN,
		explicitApiToken, getInput("token"), process.env.SPONSORS_TOKEN, process.env.GH_TOKEN,
	]);
	const fallback = pick([
		explicitApiToken, getInput("token"), process.env.SPONSORS_TOKEN,
		explicitPushToken, getInput("push-token"), process.env.GITHUB_TOKEN,
	], primary);
	return { primary, fallback };
}

export function buildGitEnv({ auth = false, token, extraEnv } = {}) {
	const env = { ...process.env, ...extraEnv, GIT_TERMINAL_PROMPT: "0" };
	const resolvedToken = (token || "").trim();
	if (!auth || !resolvedToken) return env;

	const serverUrl = (process.env.GITHUB_SERVER_URL || "https://github.com").replace(/\/+$/, "");
	const basic = Buffer.from(`x-access-token:${resolvedToken}`, "utf8").toString("base64");
	const baseCount = Number.parseInt(env.GIT_CONFIG_COUNT ?? "0", 10);
	const offset = Number.isFinite(baseCount) && baseCount > 0 ? baseCount : 0;
	env.GIT_CONFIG_COUNT = String(offset + 2);
	env[`GIT_CONFIG_KEY_${offset}`] = `http.${serverUrl}/.extraheader`;
	env[`GIT_CONFIG_VALUE_${offset}`] = "";
	env[`GIT_CONFIG_KEY_${offset + 1}`] = `http.${serverUrl}/.extraheader`;
	env[`GIT_CONFIG_VALUE_${offset + 1}`] = `AUTHORIZATION: basic ${basic}`;
	return env;
}

function runGit(
	args,
	repoDir,
	{ check = true, inputText, env, auth = false, token, fallbackToken } = {},
) {
	const execOnce = (tok) =>
		spawnSync("git", args, {
			cwd: repoDir, timeout: 60000, maxBuffer: 16 * 1024 * 1024,
			input: inputText, env: buildGitEnv({ auth, token: tok, extraEnv: env }), encoding: "utf-8",
		});

	let res = execOnce(token);
	if (!res.error && res.status !== 0 && auth && fallbackToken && fallbackToken !== token) {
		res = execOnce(fallbackToken);
	}
	if (res.error) {
		if (check) throw res.error;
		return { returncode: 1, stdout: "", stderr: String(res.error) };
	}

	const returncode = res.status ?? 1;
	const stdout = res.stdout ? String(res.stdout) : "";
	const stderr = res.stderr ? String(res.stderr) : "";
	if (check && returncode !== 0) {
		const detail = stderr.trim() || stdout.trim();
		throw new Error(`Command failed: git ${args.join(" ")}${detail ? `\n${detail}` : ""}`);
	}
	return { returncode, stdout, stderr };
}

export function gitIdentityEnv(repoDir) {
	const env = { ...process.env };
	for (const role of ["AUTHOR", "COMMITTER"]) {
		if (runGit(["var", `GIT_${role}_IDENT`], repoDir, { check: false }).returncode !== 0) {
			env[`GIT_${role}_NAME`] ||= "github-actions[bot]";
			env[`GIT_${role}_EMAIL`] ||= "41898282+github-actions[bot]@users.noreply.github.com";
		}
	}
	return env;
}

export function syncBranchRef(branch, repoDir, { fetchRemote = false, pushToken, apiToken } = {}) {
	const safeBranch = validateBranchName(branch, repoDir);
	const ref = `refs/heads/${safeBranch}`;
	const { primary, fallback } = resolveGitTokens(pushToken, apiToken);
	const authOpts = { auth: true, token: primary, fallbackToken: fallback };
	const localExists =
		runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], repoDir, { check: false }).returncode === 0;

	if (fetchRemote || !localExists) {
		const lsRes = runGit(["ls-remote", "--exit-code", "--heads", "origin", "--", ref], repoDir, {
			check: false, ...authOpts,
		});
		const exactLine = lsRes.returncode === 0
			? lsRes.stdout.split(/\r?\n/).find((l) => l.endsWith(`\t${ref}`))
			: "";
		if (exactLine) {
			runGit(["fetch", "--no-tags", "origin", `+${ref}:${ref}`], repoDir, authOpts);
			return exactLine.split(/\s+/)[0] || null;
		}
	}
	return null;
}

export function readBranchFile(branch, filename, repoDir) {
	const safeBranch = validateBranchName(branch, repoDir);
	const res = runGit(["show", `refs/heads/${safeBranch}:${filename}`], repoDir, { check: false });
	return res.returncode === 0 ? res.stdout : null;
}

function buildBranchTree(svgPaths, ref, repoDir) {
	const updated = new Set();
	const lines = svgPaths.map((p) => {
		const name = baseName(p);
		updated.add(name);
		return `100644 blob ${runGit(["hash-object", "-w", "--", p], repoDir).stdout.trim()}\t${name}`;
	});
	const existing = runGit(["ls-tree", ref], repoDir, { check: false });
	if (existing.returncode === 0) {
		for (const line of existing.stdout.split(/\r?\n/)) {
			const name = line.includes("\t") ? line.slice(line.indexOf("\t") + 1) : "";
			if (name && !updated.has(name) && !GENERATED_CARD_FILE_RE.test(name)) lines.push(line);
		}
	}
	return runGit(["mktree"], repoDir, {
		inputText: lines.length ? `${lines.join("\n")}\n` : "",
	}).stdout.trim();
}

function commitTreeToRef(svgPaths, treeSha, ref, repoDir) {
	const namesLabel = svgPaths.map(baseName).join(", ");
	const commitSha = runGit(["commit-tree", treeSha, "-m", `chore: update ${namesLabel}`], repoDir, {
		env: gitIdentityEnv(repoDir),
	}).stdout.trim();
	runGit(["update-ref", ref, commitSha], repoDir);
	return { commitSha, namesLabel };
}

function pushRefWithRetry(ref, branch, svgPaths, repoDir, remoteSha, tokens) {
	const authOpts = { auth: true, token: tokens.primary, fallbackToken: tokens.fallback };
	const leaseArg = remoteSha !== null ? `--force-with-lease=${ref}:${remoteSha}` : "--force";
	const firstPush = runGit(["push", leaseArg, "origin", `${ref}:${ref}`], repoDir, { check: false, ...authOpts });
	if (firstPush.returncode === 0) return;

	if (remoteSha !== null && /stale info|rejected/i.test(firstPush.stderr)) {
		syncBranchRef(branch, repoDir, { fetchRemote: true, pushToken: tokens.primary, apiToken: tokens.fallback });
		commitTreeToRef(svgPaths, buildBranchTree(svgPaths, ref, repoDir), ref, repoDir);
		runGit(["push", "--force", "origin", `${ref}:${ref}`], repoDir, authOpts);
		return;
	}
	const detail = firstPush.stderr.trim() || firstPush.stdout.trim();
	throw new Error(`Command failed: git push ${leaseArg} origin ${ref}:${ref}${detail ? `\n${detail}` : ""}`);
}

export function publishToBranch(
	svgPaths,
	branch,
	push,
	repoDir,
	{ alreadySynced = false, remoteSha, pushToken, apiToken } = {},
) {
	const safeBranch = validateBranchName(branch, repoDir);
	const ref = `refs/heads/${safeBranch}`;
	const tokens = resolveGitTokens(pushToken, apiToken);
	const resolvedRemoteSha = alreadySynced
		? (remoteSha ?? null)
		: syncBranchRef(safeBranch, repoDir, { fetchRemote: push, pushToken: tokens.primary, apiToken: tokens.fallback });

	const treeSha = buildBranchTree(svgPaths, ref, repoDir);
	const tipRes = runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], repoDir, { check: false });
	const tip = tipRes.returncode === 0 ? tipRes.stdout.trim() : null;
	if (tip) {
		const tipTree = runGit(["rev-parse", `${tip}^{tree}`], repoDir).stdout.trim();
		const hasParent = runGit(["rev-parse", "--verify", "--quiet", `${tip}^`], repoDir, { check: false }).returncode === 0;
		if (tipTree === treeSha && !hasParent) {
			process.stdout.write(`Branch '${branch}' is already up to date (${tip.slice(0, 7)})\n`);
			if (push && resolvedRemoteSha !== tip) {
				pushRefWithRetry(ref, branch, svgPaths, repoDir, resolvedRemoteSha, tokens);
				process.stdout.write(`Pushed '${branch}' to origin\n`);
			}
			return;
		}
	}

	const { commitSha, namesLabel } = commitTreeToRef(svgPaths, treeSha, ref, repoDir);
	process.stdout.write(`Updated branch '${branch}' (${commitSha.slice(0, 7)}) with ${namesLabel}\n`);
	if (push) {
		pushRefWithRetry(ref, branch, svgPaths, repoDir, resolvedRemoteSha, tokens);
		process.stdout.write(`Pushed '${branch}' to origin\n`);
	}
}
