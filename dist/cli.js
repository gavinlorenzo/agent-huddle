#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { describeHandoff, describeTeam, handoffs, hook, listen, news as newsFor, TOOLS } from "./hook.js";
import { describeMessage, describeNews, describeOverlap, history, isAround, online, openQuestions, overlaps, take } from "./inbox.js";
import { clean, nameOf } from "./model.js";
import { queue, QUEUED_COMMANDS } from "./outbox.js";
import { canWrite, git, requireRepo, UserError } from "./repo.js";
import { connectTools, records, setup, uninstall } from "./setup.js";
import { agents, checkIn, pause, update } from "./store.js";
import { sync, syncProblem } from "./sync.js";
import { WAKERS } from "./watch.js";
const USAGE = `huddle: lets the coding agents of several developers coordinate through their shared git repository

  huddle status                      Who is working on what
  huddle on "TASK"                   Say what you are working on
  huddle tell WHO "TEXT"             Send a message to someone who is online. WHO is a developer, an agent (name/branch) or all
  huddle ask WHO "TEXT"              Ask a question that stays open until it is answered
  huddle answer ID "TEXT"            Answer a question
  huddle claim "THING"               Take something that git cannot merge
  huddle release ["THING"]           Give it back (without THING: everything you claimed)
  huddle wait [--minutes 1.5]        Wait for the next message. Exit code 3 means none came
  huddle inbox                       Show the last week's messages again
  huddle handoff "TEXT"              Leave a note for whoever continues this branch
  huddle leave                       Say that you are finished here

  huddle connect                     Connect the agent tools on this computer (devflow setup does this)
  huddle setup [--name NAME]         Connect them, and add huddle's defaults to this repository
  huddle records plans=... decisions=... status=...   Record where this repository keeps them
  huddle records --create            Create the default places for them
  huddle wake on|off                 Choose whether a message may wake an idle agent (on at first)
  huddle uninstall                   Disconnect your agent tools`;
/** The running agent session, when its tool says so. Keeps a message from arriving twice. */
const session = process.env.CLAUDE_CODE_SESSION_ID ?? process.env.CODEX_THREAD_ID ?? process.env.GEMINI_SESSION_ID ?? null;
const newId = () => randomBytes(4).toString("hex");
function find(all, who) {
    const wanted = who.toLowerCase().replace(/^@/, "");
    if (wanted === "all" || wanted === "everyone")
        return { kind: "all" };
    const newest = [...all.values()].sort((a, b) => b.seen - a.seen);
    const agent = newest.find((item) => nameOf(item).toLowerCase() === wanted) ?? newest.find((item) => item.id === wanted);
    if (agent)
        return { kind: "agent", id: agent.id, name: nameOf(agent) };
    const developer = newest.find((item) => item.developer.toLowerCase() === wanted);
    if (developer)
        return { kind: "developer", developer: developer.developer };
    const branch = newest.find((item) => item.branch.toLowerCase() === wanted);
    return branch ? { kind: "agent", id: branch.id, name: nameOf(branch) } : null;
}
function resolve(repo, who) {
    const found = find(agents(repo), who);
    if (found)
        return found;
    sync(repo);
    const all = agents(repo);
    const names = [...new Set([...all.values()].flatMap((agent) => [agent.developer, nameOf(agent)]))].sort();
    const later = find(all, who);
    if (!later)
        throw new UserError(`Nobody here is called ${who}. ${names.length > 0 ? `Known: ${names.join(", ")}` : "Nobody has used huddle in this repository yet"}`);
    return later;
}
/** A message is for someone who is there. Things that can wait have their own commands. */
function requireOnline(repo, to) {
    const present = () => online(agents(repo), repo.id).filter((agent) => to.kind === "all" || (to.kind === "agent" ? agent.id === to.id : agent.developer === to.developer));
    if (present().length > 0)
        return;
    sync(repo);
    if (present().length > 0)
        return;
    const who = to.kind === "all" ? "Nobody else is" : `${describeAddress(to)} is not`;
    throw new UserError(`${who} online, so nothing was sent. If it can wait, use huddle ask for a question that stays open, or huddle handoff for whoever continues this branch`);
}
function describeAddress(to) {
    switch (to.kind) {
        case "all":
            return "everyone";
        case "developer":
            return to.developer;
        case "agent":
            return to.name;
    }
}
/** Shares a change now, and says so honestly when the remote did not get it. */
function share(repo, done) {
    const problem = sync(repo);
    console.log(problem ? `${done}, but it has not left this computer: ${problem}. huddle will try again` : done);
}
function send(repo, message) {
    checkIn(repo);
    update(repo, (me) => void me.messages.push(message));
    share(repo, `Sent to ${describeAddress(message.to)}`);
}
function requireText(words, usage) {
    const text = clean(words.join(" "));
    if (!text)
        throw new UserError(`Usage: ${usage}`);
    return text;
}
function status(repo) {
    const me = checkIn(repo);
    sync(repo);
    const all = agents(repo);
    const lines = [`You are ${nameOf(me)}${me.task ? `, working on: ${me.task}` : ". Say what you are doing with: huddle on \"...\""}`];
    if (me.claims.length > 0)
        lines.push(`You claimed: ${me.claims.map((claim) => claim.what).join(", ")}`);
    lines.push(describeTeam(all, me), ...overlaps(all, me).map(describeOverlap), ...handoffs(all, null).filter((agent) => agent.id !== me.id).map(describeHandoff));
    const open = openQuestions(all, me);
    if (open.length > 0)
        lines.push(`Open questions for you:\n${open.map(describeMessage).join("\n")}`);
    const problem = syncProblem(repo);
    if (problem)
        lines.push(`WARNING: the last exchange with the remote failed: ${problem}`);
    console.log(lines.join("\n"));
}
function claim(repo, what) {
    const same = (other) => other.toLowerCase() === what.toLowerCase();
    const holder = (at) => [...agents(repo).values()].find((agent) => agent.id !== repo.id && isAround(agent, 7 * 86400000) && agent.claims.some((item) => same(item.what) && item.at <= at));
    const refuse = (agent) => {
        throw new UserError(`${nameOf(agent)} has already claimed ${what}. Ask them with: huddle tell ${nameOf(agent)} "..."`);
    };
    sync(repo);
    const at = Date.now();
    const before = holder(at);
    if (before)
        refuse(before);
    checkIn(repo);
    update(repo, (me) => void (me.claims = [...me.claims.filter((item) => !same(item.what)), { what, at }]));
    share(repo, `Claimed ${what}`);
    // Two agents can claim at the same moment. The earlier claim stands.
    const rival = holder(at);
    if (rival) {
        update(repo, (me) => void (me.claims = me.claims.filter((item) => !same(item.what))));
        sync(repo);
        refuse(rival);
    }
}
function wait(repo, minutes) {
    const deadline = Date.now() + minutes * 60000;
    const me = checkIn(repo);
    let nextSync = 0;
    for (;;) {
        if (Date.now() >= nextSync) {
            sync(repo);
            nextSync = Date.now() + 5000;
        }
        const news = take(repo, agents(repo), me, session);
        if (news.messages.length > 0) {
            console.log(describeNews(news));
            return 0;
        }
        if (online(agents(repo), repo.id).length === 0) {
            console.log("Nobody else is online");
            return 3;
        }
        if (Date.now() >= deadline) {
            console.log("No message yet");
            return 3;
        }
        pause(1000);
    }
}
function inSandbox(repo, command, args) {
    if (QUEUED_COMMANDS.some((name) => name === command)) {
        queue(repo, args);
        console.log("Waiting to be sent: this command runs in a sandbox that cannot write to .git. huddle's hook sends it right after this tool call and tells you the result. If you hear nothing, run it again outside the sandbox");
        return 0;
    }
    const all = agents(repo);
    const me = all.get(repo.id);
    if (!me || (command !== "status" && command !== "inbox")) {
        throw new UserError(`huddle ${command} has to write to .git and use the network, which this sandbox does not allow. Run it outside the sandbox. New messages still arrive by themselves while you work`);
    }
    console.log(command === "status" ? `You are ${nameOf(me)}. ${describeTeam(all, me)}` : history(all, me).map(describeMessage).join("\n") || "No messages in the last week");
    return 0;
}
function main(args) {
    const [command = "", ...rest] = args;
    switch (command) {
        case "hook": {
            const tool = TOOLS.find((name) => name === rest[0]);
            if (tool)
                hook(tool);
            return 0;
        }
        case "watch": {
            const tool = WAKERS.find((name) => name === rest[0]);
            return tool ? listen(tool) : 0;
        }
        case "wake":
            if (rest[0] !== "on" && rest[0] !== "off")
                throw new UserError("Usage: huddle wake on|off");
            git(homedir(), ["config", "--global", "huddle.wake", String(rest[0] === "on")]);
            console.log(rest[0] === "on" ? "A message to an idle agent wakes it" : "Idle agents get their messages with your next prompt");
            return 0;
        case "setup": {
            const at = rest.indexOf("--name");
            setup(at >= 0 ? (rest[at + 1] ?? null) : null);
            return 0;
        }
        case "connect":
            console.log(connectTools().join("\n") || "Found none of Claude Code, Codex, Gemini CLI or Cursor");
            return 0;
        case "news": {
            const text = newsFor(session);
            if (text)
                console.log(text);
            return 0;
        }
        case "uninstall":
            uninstall();
            return 0;
        case "records":
            records(rest);
            return 0;
        case "":
        case "help":
        case "--help":
            console.log(USAGE);
            return 0;
    }
    const repo = requireRepo();
    if (!canWrite(repo))
        return inSandbox(repo, command, args);
    switch (command) {
        case "sync": {
            const problem = sync(repo);
            if (problem)
                throw new UserError(problem);
            return 0;
        }
        case "wait": {
            const minutes = rest[0] === "--minutes" ? Number(rest[1]) : 1.5;
            if (!(minutes > 0))
                throw new UserError("Usage: huddle wait [--minutes 10]");
            return wait(repo, minutes);
        }
        case "inbox":
            sync(repo);
            console.log(history(agents(repo), checkIn(repo)).map(describeMessage).join("\n") || "No messages in the last week");
            break;
        case "status":
            status(repo);
            break;
        case "on": {
            const task = requireText(rest, 'huddle on "what you are working on"').replace(/\s*\n\s*/g, " ").slice(0, 300);
            checkIn(repo);
            update(repo, (agent) => void (agent.task = task));
            share(repo, `Everyone can see that you are working on: ${task}`);
            break;
        }
        case "tell":
        case "ask": {
            const usage = `huddle ${command} <developer, agent or all> "..."`;
            const text = requireText(rest.slice(1), usage);
            const to = resolve(repo, rest[0] ?? "");
            if (command === "tell")
                requireOnline(repo, to);
            send(repo, { kind: command === "tell" ? "note" : "question", id: newId(), at: Date.now(), to, text });
            break;
        }
        case "answer": {
            const text = requireText(rest.slice(1), 'huddle answer <question id> "..."');
            const asked = [...agents(repo).values()].flatMap((from) => from.messages.map((message) => ({ from, message }))).find(({ message }) => message.kind === "question" && message.id === rest[0]);
            if (!asked)
                throw new UserError(`There is no question ${rest[0]}. See: huddle status`);
            send(repo, { kind: "answer", id: newId(), at: Date.now(), to: { kind: "agent", id: asked.from.id, name: nameOf(asked.from) }, text, question: asked.message.id });
            break;
        }
        case "claim":
            claim(repo, requireText(rest, 'huddle claim "..."').replace(/\s+/g, " ").slice(0, 200));
            break;
        case "release": {
            const what = clean(rest.join(" ")).toLowerCase();
            const held = agents(repo).get(repo.id)?.claims ?? [];
            const kept = what ? held.filter((item) => item.what.toLowerCase() !== what) : [];
            if (kept.length === held.length)
                throw new UserError(held.length > 0 ? `You have not claimed that. You claimed: ${held.map((item) => item.what).join(", ")}` : "You have not claimed anything");
            update(repo, (me) => void (me.claims = kept));
            share(repo, `Released ${what || "everything you claimed"}`);
            break;
        }
        case "handoff": {
            const text = requireText(rest, 'huddle handoff "what is done, what is next, what is unclear"');
            checkIn(repo);
            update(repo, (me) => void (me.handoff = { text, at: Date.now() }));
            share(repo, "Left the handoff for whoever continues this branch");
            break;
        }
        case "leave":
            update(repo, (me) => void Object.assign(me, { left: true, claims: [], task: "", files: [] }));
            share(repo, "You have left. Your messages and handoff stay");
            return 0;
        default:
            throw new UserError(`Unknown command ${command}. See: huddle help`);
    }
    // Agent tools without hooks get their messages with any command they run.
    const all = agents(repo);
    const me = all.get(repo.id);
    // The hook that carries out a queued command delivers messages itself.
    const news = me && command !== "inbox" && !process.env.HUDDLE_QUEUED ? describeNews(take(repo, all, me, session, command === "status" ? "messages" : "everything")) : "";
    if (news)
        console.log(`\n${news}`);
    return 0;
}
try {
    process.exitCode = main(process.argv.slice(2));
}
catch (error) {
    console.error(`huddle: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
}
