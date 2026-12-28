// Exchanges the shared state with the remote.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { git, tryGit } from "./repo.js";
import { agents, IN, OUT, withLock, writeFile } from "./store.js";
const KEEP_AGENTS = 30 * 24 * 60 * 60 * 1000;
const SENT = "refs/huddle/sent/";
const lastSync = (repo) => join(repo.home, "last-sync");
const problemFile = (repo) => join(repo.home, "problem");
export function remoteOf(repo) {
    const remotes = (tryGit(repo.root, ["remote"]) ?? "").split("\n").map((name) => name.trim()).filter(Boolean);
    return remotes.includes("origin") ? "origin" : (remotes[0] ?? null);
}
/** Why the last exchange with the remote failed, or null. */
export function syncProblem(repo) {
    return existsSync(problemFile(repo)) ? readFileSync(problemFile(repo), "utf8") : null;
}
function refs(repo, prefix) {
    const lines = git(repo.root, ["for-each-ref", "--format=%(objectname) %(refname)", prefix]).split("\n").filter(Boolean);
    return new Map(lines.map((line) => [line.slice(line.indexOf(" ") + 1 + prefix.length).trim(), line.slice(0, line.indexOf(" "))]));
}
function exchange(repo, remote) {
    const sent = refs(repo, SENT);
    const unsent = [...refs(repo, OUT)].filter(([id, commit]) => sent.get(id) !== commit);
    if (unsent.length > 0) {
        git(repo.root, ["push", "--quiet", "--no-verify", "--force", remote, ...unsent.map(([id]) => `${OUT}${id}:refs/huddle/${id}`)], { seconds: 30 });
        for (const [id, commit] of unsent)
            git(repo.root, ["update-ref", SENT + id, commit]);
    }
    git(repo.root, ["fetch", "--quiet", "--prune", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", remote, `+refs/huddle/*:${IN}*`], { seconds: 30 });
    const old = [...agents(repo).values()].filter((agent) => Date.now() - agent.seen > KEEP_AGENTS);
    for (const agent of old) {
        tryGit(repo.root, ["push", "--quiet", "--no-verify", remote, `:refs/huddle/${agent.id}`]);
        for (const prefix of [OUT, IN, SENT])
            tryGit(repo.root, ["update-ref", "-d", prefix + agent.id]);
    }
}
/** Sends and receives now. Returns the problem, or null when it worked. */
export function sync(repo) {
    const remote = remoteOf(repo);
    if (!remote)
        return "this repository has no remote, so only agents on this computer can see each other";
    const problem = withLock(repo, "sync", 35000, 90000, () => {
        try {
            exchange(repo, remote);
            rmSync(problemFile(repo), { force: true });
            return "";
        }
        catch (error) {
            const detail = error instanceof Error && "stderr" in error ? String(error.stderr) : String(error);
            const reason = detail.trim().split("\n").filter(Boolean).pop() ?? "unknown problem";
            writeFile(problemFile(repo), reason);
            return reason;
        }
        finally {
            writeFile(lastSync(repo), "");
        }
    });
    return problem === null ? "another huddle command is still talking to the remote" : problem || null;
}
/** Starts a sync that this process does not wait for, unless one ran in the last `seconds`. */
export function syncInBackground(repo, seconds) {
    const file = lastSync(repo);
    if (existsSync(file) && Date.now() - statSync(file).mtimeMs < seconds * 1000)
        return;
    writeFile(file, "");
    spawn(process.execPath, [fileURLToPath(new URL("./cli.js", import.meta.url)), "sync"], {
        cwd: repo.root,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
    }).unref();
}
