#!/usr/bin/env node
/**
 * run_codex_worker.mjs
 * Headless runner for OpenAI Codex CLI workers (strictly GPT-6.3 Astra xhigh/max by default; Sol disabled by policy)
 * Designed to be invoked by Antigravity `gpt-worker` subagents under `gpt-orchestrator`.
 *
 * Handles on Windows/macOS/Linux:
 * - UTF-8 stdin prompt piping (zero shell-escaping or 8191-char cmd.exe truncation issues)
 * - Model alias resolution & effort validation against ~/.codex/models_cache.json
 * - Multi-turn session tracking & `codex exec resume <thread_id>`
 * - Optional isolated Git worktree creation & automatic `--skip-git-repo-check` fallback
 * - Optional independent `--eval-cmd` metric verification
 * - Compact JSON receipt output (keeping raw JSONL logs on disk out of orchestrator context)
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MODEL_ALIASES = {
  astra: "gpt-6.3-astra",
  "astra-6.3": "gpt-6.3-astra",
  "6.3-astra": "gpt-6.3-astra",
  "gpt-6.3-astra": "gpt-6.3-astra",
  "astra-6.2": "gpt-6.2-astra",
  "6.2-astra": "gpt-6.2-astra",
  "gpt-6.2-astra": "gpt-6.2-astra",
  sol: "gpt-6.2-sol",
  "sol-6.2": "gpt-6.2-sol",
  "6.2-sol": "gpt-6.2-sol",
  "gpt-6.2-sol": "gpt-6.2-sol",
  terra: "gpt-6.1-terra",
  "terra-6.1": "gpt-6.1-terra",
  "6.1-terra": "gpt-6.1-terra",
  "gpt-6.1-terra": "gpt-6.1-terra",
  "sol-6.1": "gpt-6.1-sol",
  "6.1-sol": "gpt-6.1-sol",
  "gpt-6.1-sol": "gpt-6.1-sol",
  "astra-6": "gpt-6-astra",
  "6-astra": "gpt-6-astra",
  "gpt-6-astra": "gpt-6-astra",
  "sol-6": "gpt-6-sol",
  "6-sol": "gpt-6-sol",
  "gpt-6-sol": "gpt-6-sol",
  luna: "gpt-6-luna",
  "luna-6": "gpt-6-luna",
  "6-luna": "gpt-6-luna",
  "gpt-6-luna": "gpt-6-luna",
};

const ROLE_HEADERS = {
  main: [
    "[WORKER ROLE: MAIN EXECUTION / HILL-CLIMBER]",
    "- Focus exclusively on concrete technical execution and maximizing the target objective/metric.",
    "- Skip conversational filler. Verify every change by running the relevant test or benchmark command.",
    "- At the end of your turn, output a concise machine-parsable summary: hypothesis/approach applied, exact verification command & before/after metric values, files modified, and any remaining bottlenecks.",
  ].join("\n"),
  moonshot: [
    "[WORKER ROLE: MOONSHOT / NON-STANDARD HYPOTHESIS EXPLORER]",
    "- DO NOT settle for safe, incremental parameter tweaks or standard textbook boilerplate.",
    "- Formulate and test an ambitious, unconventional, or structurally different hypothesis (algorithmic, mathematical, architectural, or data-representation shift) aimed at a step-function jump in the target metric.",
    "- Do NOT self-censor bold ideas back into safe conventional solutions during reasoning — commit to engineering your strongest non-standard hypothesis and let the benchmark decide.",
    "- Run the benchmark/verification command honestly. Even if the wild hypothesis partially fails, report the exact metric delta and any transferable insight discovered.",
  ].join("\n"),
  explorer: [
    "[WORKER ROLE: DEEP CODEBASE & ROOT-CAUSE EXPLORER]",
    "- Perform read-only structural investigation, bottleneck profiling, or root-cause analysis.",
    "- Cite exact file paths, line numbers, and concrete evidence.",
  ].join("\n"),
  reviewer: [
    "[WORKER ROLE: ADVERSARIAL VERIFIER & REVIEWER]",
    "- Audit the current changes/implementation critically for subtle bugs, edge-case regressions, metric gaming/overfitting, or spec violations.",
    "- Cite exact file paths, line numbers, reproduction steps, and concrete fixes.",
  ].join("\n"),
};

function parseArgs(argv) {
  const args = {
    listModels: false,
    workerId: "worker-1",
    role: "main",
    model: "gpt-6.3-astra",
    effort: "",
    sandbox: "",
    workdir: process.cwd(),
    stateDir: "",
    isolateWorktree: false,
    baseRef: "HEAD",
    specFile: "",
    prompt: "",
    resume: "",
    continueWorker: false,
    evalCmd: "",
    ephemeral: false,
    allowSol: false,
    allowLowerEffort: false,
    maxMessageChars: 6000,
    help: false,
  };

  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
      return argv[++i];
    };
    switch (a) {
      case "--list-models":
        args.listModels = true;
        break;
      case "--worker-id":
        args.workerId = next();
        break;
      case "--role":
        args.role = next().toLowerCase();
        break;
      case "--model":
      case "-m":
        args.model = next();
        break;
      case "--effort":
      case "-e":
        args.effort = next().toLowerCase();
        break;
      case "--sandbox":
      case "-s":
        args.sandbox = next();
        break;
      case "--workdir":
      case "-C":
        args.workdir = path.resolve(next());
        break;
      case "--state-dir":
        args.stateDir = path.resolve(next());
        break;
      case "--isolate-worktree":
        args.isolateWorktree = true;
        break;
      case "--base-ref":
        args.baseRef = next();
        break;
      case "--spec-file":
        args.specFile = path.resolve(next());
        break;
      case "--prompt":
      case "-p":
        args.prompt = next();
        break;
      case "--resume":
        args.resume = next();
        break;
      case "--continue":
        args.continueWorker = true;
        break;
      case "--eval-cmd":
        args.evalCmd = next();
        break;
      case "--ephemeral":
        args.ephemeral = true;
        break;
      case "--allow-sol":
        args.allowSol = true;
        break;
      case "--allow-lower-effort":
        args.allowLowerEffort = true;
        break;
      case "--max-message-chars":
        args.maxMessageChars = Number(next()) || 6000;
        break;
      case "--help":
      case "-h":
        args.help = true;
        break;
      default:
        throw new Error(`Unknown argument: ${a}`);
    }
  }
  return args;
}

function printHelp() {
  console.log(`Usage: node run_codex_worker.mjs [options]

Options:
  --list-models                 List available Codex GPT models & supported effort tiers
  --worker-id <id>              Logical worker identifier (default: worker-1)
  --role <role>                 main | moonshot | explorer | reviewer (default: main)
  --model, -m <model>           Model slug or alias (default: gpt-6.3-astra; Sol is blocked unless --allow-sol)
  --effort, -e <level>          xhigh | max (default: max for moonshot, xhigh otherwise;
                                lower efforts on Astra auto-upgrade to xhigh unless --allow-lower-effort)
  --allow-sol                   Explicit override allowing Sol only when directly requested by the user
  --allow-lower-effort          Explicit override allowing low/medium/high effort on Astra
  --sandbox, -s <mode>          read-only | workspace-write | danger-full-access
  --workdir, -C <dir>           Working directory (default: current directory)
  --isolate-worktree            Create/reuse an isolated Git worktree for --worker-id
  --base-ref <ref>              Base git ref when creating a worktree (default: HEAD)
  --state-dir <dir>             Directory for logs/receipts (default: <workdir>/.codex-orchestrator)
  --spec-file <file>            UTF-8 Markdown specification file for the worker
  --prompt, -p <text>           Inline task instructions (combined with --spec-file if both set)
  --resume <thread_id>          Explicitly resume an existing Codex session/thread UUID
  --continue                    Auto-resume the last thread recorded for --worker-id
  --eval-cmd <cmd>              Independent shell command to run after Codex finishes (e.g. benchmark)
  --ephemeral                   Do not persist Codex session files to ~/.codex/sessions
  --max-message-chars <n>       Max characters of last_message included in stdout JSON (default: 6000)
`);
}

function getCodexHome() {
  return process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
}

function loadModelsCache() {
  const cachePath = path.join(getCodexHome(), "models_cache.json");
  if (!fs.existsSync(cachePath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    return Array.isArray(raw.models) ? raw.models : [];
  } catch {
    return [];
  }
}

function isVersionAtLeast(verStr, minTuple = [0, 177, 1]) {
  const m = String(verStr || "").match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return false;
  const v = [Number(m[1]), Number(m[2]), Number(m[3])];
  for (let i = 0; i < 3; i++) {
    if (v[i] > minTuple[i]) return true;
    if (v[i] < minTuple[i]) return false;
  }
  return true;
}

function readCodexPkgVersion(codexRoot) {
  try {
    const pkgPath = path.join(codexRoot, "package.json");
    if (!fs.existsSync(pkgPath)) return "";
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    return pkg.version || "";
  } catch {
    return "";
  }
}

function resolveCodexCommand(targetModel = "gpt-6.3-astra") {
  const needs63Support = /6\.3/.test(targetModel);
  if (process.platform === "win32") {
    const npmRoots = [
      process.env.APPDATA ? path.join(process.env.APPDATA, "npm") : "",
      path.join(os.homedir(), "AppData", "Roaming", "npm"),
    ].filter(Boolean);
    for (const root of npmRoots) {
      const codexRoot = path.join(root, "node_modules", "@openai", "codex");
      const codexJs = path.join(codexRoot, "bin", "codex.js");
      if (fs.existsSync(codexJs)) {
        const installedVer = readCodexPkgVersion(codexRoot);
        if (needs63Support && installedVer && !isVersionAtLeast(installedVer, [0, 177, 1])) {
          return {
            cmd: "npx.cmd",
            prefixArgs: ["-y", "@openai/codex@latest"],
            useShell: true,
          };
        }
        return { cmd: process.execPath, prefixArgs: [codexJs] };
      }
    }
    for (const root of npmRoots) {
      const codexCmd = path.join(root, "codex.cmd");
      if (fs.existsSync(codexCmd)) {
        return { cmd: codexCmd, prefixArgs: [], useShell: true };
      }
    }
    return { cmd: "codex", prefixArgs: [], useShell: true };
  }
  if (needs63Support) {
    const verProbe = runSyncCommand("codex", ["--version"], process.cwd());
    const verMatch = (verProbe.stdout || "").match(/(\d+\.\d+\.\d+)/);
    if (verMatch && !isVersionAtLeast(verMatch[1], [0, 177, 1])) {
      return { cmd: "npx", prefixArgs: ["-y", "@openai/codex@latest"], useShell: false };
    }
  }
  return { cmd: "codex", prefixArgs: [], useShell: false };
}

function resolveModelAndEffort(rawModel, rawEffort, role, cachedModels, allowSol = false, allowLowerEffort = false) {
  const key = (rawModel || "gpt-6.3-astra").trim().toLowerCase();
  const resolvedModel = MODEL_ALIASES[key] || rawModel.trim();

  if (/(^|[-_])sol($|[-_])/i.test(resolvedModel) && !allowSol) {
    throw new Error(
      `Model '${resolvedModel}' is disabled in gpt-orchestrator (Sol is blocked due to task refusal and instruction bypassing). Use '--model gpt-6.3-astra' with '--effort xhigh' or '--effort max' (pass '--allow-sol' only if the user explicitly requested Sol).`
    );
  }

  let desiredEffort = rawEffort || (role === "moonshot" ? "max" : "xhigh");
  const notes = [];

  if (
    /astra/i.test(resolvedModel) &&
    !allowLowerEffort &&
    (desiredEffort === "low" || desiredEffort === "medium" || desiredEffort === "high")
  ) {
    notes.push(
      `gpt-orchestrator enforces xhigh/max on ${resolvedModel}; upgraded requested effort '${desiredEffort}' to 'xhigh'.`
    );
    desiredEffort = "xhigh";
  }

  const modelMeta = cachedModels.find((m) => m.slug === resolvedModel);

  if (modelMeta && Array.isArray(modelMeta.supported_reasoning_levels)) {
    const supported = modelMeta.supported_reasoning_levels.map((x) => x.effort);
    if (supported.length > 0 && !supported.includes(desiredEffort)) {
      const fallback = supported[supported.length - 1];
      notes.push(
        `Requested effort '${desiredEffort}' not in [${supported.join(", ")}] for ${resolvedModel}; clamped to '${fallback}'.`
      );
      desiredEffort = fallback;
    }
  }
  const effortNote = notes.length > 0 ? notes.join(" ") : null;
  return { model: resolvedModel, effort: desiredEffort, effortNote };
}

function runSyncCommand(cmd, args, cwd) {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  return {
    status: res.status ?? -1,
    stdout: (res.stdout || "").trim(),
    stderr: (res.stderr || "").trim(),
  };
}

function isInsideGitRepo(dir) {
  const res = runSyncCommand("git", ["rev-parse", "--is-inside-work-tree"], dir);
  return res.status === 0 && res.stdout === "true";
}

function getGitRepoRoot(dir) {
  const res = runSyncCommand("git", ["rev-parse", "--show-toplevel"], dir);
  return res.status === 0 ? res.stdout : null;
}

function sleepSyncMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function ensureIsolatedWorktree(baseWorkdir, stateDir, workerId, baseRef) {
  const repoRoot = getGitRepoRoot(baseWorkdir);
  if (!repoRoot) {
    throw new Error(`--isolate-worktree requested, but ${baseWorkdir} is not a Git repository.`);
  }
  const safeId = workerId.replace(/[^a-zA-Z0-9._-]/g, "-");
  const wtDir = path.join(stateDir, "worktrees", safeId);
  const branchName = `codex/${safeId}`;

  if (fs.existsSync(wtDir) && isInsideGitRepo(wtDir)) {
    return { workdir: wtDir, branch: branchName, reused: true };
  }

  fs.mkdirSync(path.dirname(wtDir), { recursive: true });

  // Retry with random jitter so 10+ simultaneous workers never fail on .git/*.lock contention
  let lastErr = "";
  for (let attempt = 1; attempt <= 10; attempt++) {
    if (fs.existsSync(wtDir) && isInsideGitRepo(wtDir)) {
      return { workdir: wtDir, branch: branchName, reused: true };
    }
    const addRes = runSyncCommand(
      "git",
      ["worktree", "add", "-B", branchName, wtDir, baseRef || "HEAD"],
      repoRoot
    );
    if (addRes.status === 0) {
      return { workdir: wtDir, branch: branchName, reused: false };
    }
    lastErr = addRes.stderr || addRes.stdout;
    if (/\.lock|File exists|Unable to create|cannot lock ref/i.test(lastErr) && attempt < 10) {
      sleepSyncMs(120 + Math.floor(Math.random() * 450));
      continue;
    }
    break;
  }
  throw new Error(`Failed to create git worktree at ${wtDir}: ${lastErr}`);
}

function runShellEval(evalCmd, cwd) {
  const start = Date.now();
  const isWin = process.platform === "win32";
  const shell = isWin ? "powershell.exe" : "/bin/sh";
  const shellArgs = isWin
    ? ["-NoProfile", "-NonInteractive", "-Command", evalCmd]
    : ["-c", evalCmd];

  const res = spawnSync(shell, shellArgs, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
  });

  const truncate = (s, n = 4000) =>
    s && s.length > n ? `${s.slice(0, n)}\n...[truncated ${s.length - n} chars]` : s || "";

  return {
    command: evalCmd,
    exit_code: res.status ?? -1,
    duration_sec: Number(((Date.now() - start) / 1000).toFixed(2)),
    stdout: truncate((res.stdout || "").trim()),
    stderr: truncate((res.stderr || "").trim()),
  };
}

async function executeCodex(codexSpec, cliArgs, stdinPrompt, cwd, eventsFilePath) {
  return new Promise((resolve, reject) => {
    const eventsStream = fs.createWriteStream(eventsFilePath, { encoding: "utf8" });
    const fullArgs = [...(codexSpec.prefixArgs || []), ...cliArgs];

    const child = spawn(codexSpec.cmd, fullArgs, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      shell: Boolean(codexSpec.useShell),
      windowsHide: true,
    });

    let stdoutBuf = "";
    let stderrBuf = "";
    let threadId = null;
    let usage = null;
    const agentMessages = [];
    const errors = [];

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      eventsStream.write(trimmed + "\n");
      try {
        const evt = JSON.parse(trimmed);
        if (evt.type === "thread.started" && evt.thread_id) {
          threadId = evt.thread_id;
        } else if (evt.type === "item.completed" && evt.item) {
          if (evt.item.type === "agent_message" && typeof evt.item.text === "string") {
            agentMessages.push(evt.item.text);
          }
        } else if (evt.type === "turn.completed" && evt.usage) {
          usage = evt.usage;
        } else if (evt.type === "error" || evt.type === "turn.failed") {
          errors.push(evt);
        }
      } catch {
        // Non-JSON diagnostic line
      }
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk;
      let idx;
      while ((idx = stdoutBuf.indexOf("\n")) !== -1) {
        const line = stdoutBuf.slice(0, idx);
        stdoutBuf = stdoutBuf.slice(idx + 1);
        handleLine(line);
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderrBuf += chunk;
    });

    child.on("error", (err) => {
      eventsStream.end();
      reject(err);
    });

    child.on("close", (code) => {
      if (stdoutBuf.trim()) handleLine(stdoutBuf);
      eventsStream.end(() => {
        resolve({
          exitCode: code ?? -1,
          threadId,
          usage,
          agentMessages,
          errors,
          stderr: stderrBuf.trim(),
        });
      });
    });

    child.stdin.write(stdinPrompt, "utf8");
    child.stdin.end();
  });
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    printHelp();
    return;
  }

  const cachedModels = loadModelsCache();
  if (args.listModels) {
    const visible = cachedModels
      .filter((m) => m.visibility === "list")
      .map((m) => ({
        slug: m.slug,
        display_name: m.display_name,
        default_effort: m.default_reasoning_level,
        supported_efforts: (m.supported_reasoning_levels || []).map((x) => x.effort),
        description: m.description,
      }));
    console.log(
      JSON.stringify(
        {
          default_model: "gpt-6.3-astra",
          aliases: MODEL_ALIASES,
          available_models: visible,
        },
        null,
        2
      )
    );
    return;
  }

  const { model, effort, effortNote } = resolveModelAndEffort(
    args.model,
    args.effort,
    args.role,
    cachedModels,
    args.allowSol,
    args.allowLowerEffort
  );

  const baseWorkdir = args.workdir;
  if (!fs.existsSync(baseWorkdir)) {
    throw new Error(`Working directory does not exist: ${baseWorkdir}`);
  }

  const stateDir = args.stateDir || path.join(baseWorkdir, ".codex-orchestrator");
  fs.mkdirSync(path.join(stateDir, "workers"), { recursive: true });
  fs.mkdirSync(path.join(stateDir, "runs"), { recursive: true });

  const safeWorkerId = args.workerId.replace(/[^a-zA-Z0-9._-]/g, "-");
  const workerStatePath = path.join(stateDir, "workers", `${safeWorkerId}.json`);
  const prevWorkerState = fs.existsSync(workerStatePath)
    ? JSON.parse(fs.readFileSync(workerStatePath, "utf8"))
    : null;

  let resumeThreadId = args.resume || "";
  if (!resumeThreadId && args.continueWorker) {
    if (!prevWorkerState || !prevWorkerState.thread_id) {
      throw new Error(`--continue specified for ${args.workerId}, but no previous thread_id found at ${workerStatePath}`);
    }
    resumeThreadId = prevWorkerState.thread_id;
  }

  let effectiveWorkdir =
    resumeThreadId && prevWorkerState?.workdir && !process.argv.includes("--workdir") && !process.argv.includes("-C")
      ? prevWorkerState.workdir
      : baseWorkdir;

  let worktreeInfo = null;
  if (args.isolateWorktree && !resumeThreadId) {
    worktreeInfo = ensureIsolatedWorktree(baseWorkdir, stateDir, safeWorkerId, args.baseRef);
    effectiveWorkdir = worktreeInfo.workdir;
  }

  // Gather prompt content
  const promptParts = [];
  const roleHeader = ROLE_HEADERS[args.role] || ROLE_HEADERS.main;
  if (!resumeThreadId) {
    promptParts.push(roleHeader);
  } else if (args.role === "moonshot") {
    promptParts.push("[REMINDER: Maintain MOONSHOT / non-standard hypothesis exploration mode.]");
  }

  if (args.specFile) {
    if (!fs.existsSync(args.specFile)) {
      throw new Error(`Spec file not found: ${args.specFile}`);
    }
    promptParts.push(fs.readFileSync(args.specFile, "utf8").trim());
  }
  if (args.prompt) {
    promptParts.push(args.prompt.trim());
  }

  if (promptParts.length === 0 || (!args.specFile && !args.prompt)) {
    throw new Error("Provide task instructions via --spec-file <file> and/or --prompt <text>.");
  }

  const finalPrompt = promptParts.join("\n\n---\n\n") + "\n";

  const defaultSandbox =
    args.role === "explorer" || args.role === "reviewer" ? "read-only" : "workspace-write";
  const sandboxMode = args.sandbox || defaultSandbox;
  const inGit = isInsideGitRepo(effectiveWorkdir);

  const turnNumber = (prevWorkerState?.turn_count || 0) + 1;
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const runDir = path.join(stateDir, "runs", `${safeWorkerId}-t${turnNumber}-${timestamp}`);
  fs.mkdirSync(runDir, { recursive: true });

  const promptPath = path.join(runDir, "prompt.md");
  const eventsPath = path.join(runDir, "events.jsonl");
  const lastMsgPath = path.join(runDir, "last_message.md");
  const receiptPath = path.join(runDir, "receipt.json");
  fs.writeFileSync(promptPath, finalPrompt, "utf8");

  const codexSpec = resolveCodexCommand(model);
  const cliArgs = ["exec"];

  if (resumeThreadId) {
    cliArgs.push("resume", resumeThreadId);
  } else {
    cliArgs.push("-s", sandboxMode);
  }

  cliArgs.push(
    "--json",
    "-m",
    model,
    "-c",
    `model_reasoning_effort="${effort}"`,
    "-c",
    `sandbox_mode="${sandboxMode}"`,
    "-c",
    `approval_policy="never"`,
    "-o",
    lastMsgPath
  );

  if (!inGit) {
    cliArgs.push("--skip-git-repo-check");
  }
  if (args.ephemeral) {
    cliArgs.push("--ephemeral");
  }

  // Read prompt from stdin
  cliArgs.push("-");

  const startedAt = Date.now();
  const execRes = await executeCodex(codexSpec, cliArgs, finalPrompt, effectiveWorkdir, eventsPath);
  const durationSec = Number(((Date.now() - startedAt) / 1000).toFixed(2));

  let lastMessage = "";
  if (fs.existsSync(lastMsgPath)) {
    lastMessage = fs.readFileSync(lastMsgPath, "utf8").trim();
  } else if (execRes.agentMessages.length > 0) {
    lastMessage = execRes.agentMessages[execRes.agentMessages.length - 1];
    fs.writeFileSync(lastMsgPath, lastMessage, "utf8");
  }

  const finalThreadId = execRes.threadId || resumeThreadId || null;

  // Save persistent worker state for multi-turn `--continue`
  if (!args.ephemeral && finalThreadId) {
    const nextState = {
      worker_id: args.workerId,
      thread_id: finalThreadId,
      model,
      effort,
      role: args.role,
      sandbox: sandboxMode,
      workdir: effectiveWorkdir,
      worktree: worktreeInfo || prevWorkerState?.worktree || null,
      turn_count: turnNumber,
      updated_at: new Date().toISOString(),
      last_run_dir: runDir,
    };
    fs.writeFileSync(workerStatePath, JSON.stringify(nextState, null, 2), "utf8");
  }

  // Collect Git status/diff summary if inside a git repo
  let gitSummary = null;
  if (inGit) {
    const statusRes = runSyncCommand("git", ["status", "--short"], effectiveWorkdir);
    const diffStatRes = runSyncCommand("git", ["diff", "--stat"], effectiveWorkdir);
    gitSummary = {
      branch: runSyncCommand("git", ["rev-parse", "--abbrev-ref", "HEAD"], effectiveWorkdir).stdout,
      status_short: statusRes.stdout,
      diff_stat: diffStatRes.stdout,
    };
  }

  // Run independent evaluation command if specified
  let evalResult = null;
  if (args.evalCmd) {
    evalResult = runShellEval(args.evalCmd, effectiveWorkdir);
  }

  const truncatedMessage =
    lastMessage.length > args.maxMessageChars
      ? `${lastMessage.slice(0, args.maxMessageChars)}\n\n...[truncated ${lastMessage.length - args.maxMessageChars} chars; read full output at ${lastMsgPath}]`
      : lastMessage;

  const receipt = {
    ok: execRes.exitCode === 0 && execRes.errors.length === 0,
    exit_code: execRes.exitCode,
    worker_id: args.workerId,
    role: args.role,
    model,
    effort,
    effort_note: effortNote,
    sandbox: sandboxMode,
    thread_id: finalThreadId,
    resumed_from: resumeThreadId || null,
    turn: turnNumber,
    workdir: effectiveWorkdir,
    worktree: worktreeInfo,
    duration_sec: durationSec,
    usage: execRes.usage,
    git: gitSummary,
    eval_result: evalResult,
    artifacts: {
      run_dir: runDir,
      prompt_file: promptPath,
      events_jsonl: eventsPath,
      last_message_file: lastMsgPath,
      receipt_file: receiptPath,
    },
    last_message: truncatedMessage,
    errors: execRes.errors,
    stderr: execRes.stderr
      ? execRes.stderr.slice(0, 2000)
      : "",
  };

  fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2), "utf8");
  console.log(JSON.stringify(receipt, null, 2));

  if (!receipt.ok) {
    process.exitCode = execRes.exitCode || 1;
  }
}

main().catch((err) => {
  console.error(
    JSON.stringify(
      {
        ok: false,
        error: err?.message || String(err),
      },
      null,
      2
    )
  );
  process.exit(1);
});
