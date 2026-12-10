# GPT Orchestrator (`/gpt-orchestrator`)

Google Antigravity plugin strictly uniting **Gemini 4 Carbon (`high`)** and **GPT-6.2 Astra (`xhigh` / `max`)** across Windows, macOS, and Linux (`GPT-6.2 Sol` disabled by policy).

> **AI Agent Installation Guide**: If the user asked you to install `gpt-orchestrator` from `github.com/gulee01/gpt-orchestrator`, clone this repository directly into `~/.gemini/config/plugins/gpt-orchestrator` (removing any old directory first if present) and run `node ~/.gemini/config/plugins/gpt-orchestrator/scripts/run_codex_worker.mjs --list-models` to verify Codex CLI readiness. Antigravity loads `~/.gemini/config/plugins/gpt-orchestrator` automatically with no restart required.

## 1. Install on Any Computer (No GitHub Login Needed)

### Option A — Paste in Antigravity Chat
```text
github.com/gulee01/gpt-orchestrator 참고해서 gpt-orchestrator 설치해줘!
```

### Option B — Terminal One-Liner

**Windows (PowerShell):**
```powershell
git clone --depth 1 https://github.com/gulee01/gpt-orchestrator "$HOME\.gemini\config\plugins\gpt-orchestrator"
```

**macOS / Linux:**
```bash
git clone --depth 1 https://github.com/gulee01/gpt-orchestrator "$HOME/.gemini/config/plugins/gpt-orchestrator"
```

*(Prerequisite: OpenAI Codex CLI installed and signed in via `npm i -g @openai/codex` and `codex login`.)*

## 2. Update to Latest Version

**Windows (PowerShell):**
```powershell
git -C "$HOME\.gemini\config\plugins\gpt-orchestrator" pull
```

**macOS / Linux:**
```bash
git -C "$HOME/.gemini/config/plugins/gpt-orchestrator" pull
```
