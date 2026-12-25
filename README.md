# claude-agents-python

Subagents and skills for Claude Code, built for solo Python development. Seven subagents split the work into roles (implementation, tests, review, documentation), so you can act as the orchestrator and only make the decisions.

The design rationale and the day-to-day workflow are in [SETUP.md](./SETUP.md). This README covers installation. For JavaScript / TypeScript, see [claude-agents-javascript](https://github.com/psycloneEffect/claude-agents-javascript).

---

## Requirements

| Item | Details |
| --- | --- |
| Claude Code | Installed (the Code tab of the desktop app, or the CLI) |
| Authentication | A Claude subscription or `ANTHROPIC_API_KEY` |
| Python | 3.10 or later (used by the skills' helper scripts; no packages to install) |
| Target project | Python. The review skills work best in a `git` repository |

To use an API key, add this to your shell's configuration file:

```bash
export ANTHROPIC_API_KEY="sk-ant-..."
```

Running several subagents in parallel uses noticeably more tokens. For regular use, a subscription makes the cost easier to predict.

---

## Installation

### 1. Copy the definitions

There are two places to put them. If both contain a file with the same name, the project's copy takes precedence.

**A. For all projects (personal)**

```bash
mkdir -p ~/.claude/agents ~/.claude/skills
cp /path/to/claude-agents-python/.claude/agents/*.md ~/.claude/agents/
cp -r /path/to/claude-agents-python/.claude/skills/. ~/.claude/skills/
```

**B. For one project (can be shared through git)**

```bash
cd /path/to/your-project
mkdir -p .claude/agents .claude/skills
cp /path/to/claude-agents-python/.claude/agents/*.md .claude/agents/
cp -r /path/to/claude-agents-python/.claude/skills/. .claude/skills/
```

An easy way to work is to start with A, and copy to B once a project needs its own adjustments.

Don't copy `.claude/agent-memory/`. It holds notes the agents took while working on another project.

### 2. Add CLAUDE.md

Put it at the project root. **This file is loaded into every subagent (except the built-in Explore and Plan), so keep shared conventions here.** If you already have a `CLAUDE.md`, copy over only the sections you need.

```bash
cd /path/to/your-project
cp -n /path/to/claude-agents-python/CLAUDE.md.template ./CLAUDE.md
```

Then edit it to match your environment (see [Adapting to your environment](#adapting-to-your-environment)).

### 3. Restart Claude Code

**You must restart if you just created the `agents` or `skills` directory.** Directories that didn't exist at startup aren't watched, so that session won't pick them up.

Files added to or edited in an existing directory are picked up automatically within a few seconds.

### 4. Check the setup

Start Claude Code in the project and type `@` in the input box. If `agent-librarian`, `agent-implementer` and so on appear in the suggestions, they have been picked up.

Call one to confirm:

```text
@agent-test-runner Run the tests and tell me the result.
```

---

## Adapting to your environment

The definitions work as they are, but align these two places with your environment. Otherwise the agents will try to run commands that don't exist.

### 1. The toolchain in `CLAUDE.md`

The template assumes **uv + ruff + mypy + pytest**. Change it if yours differs.

| Assumed | Replace with, if you use something else |
| --- | --- |
| `uv run <cmd>` | `poetry run` / `python -m` / running it directly |
| `ruff check` / `ruff format` | `black` + `flake8` + `isort` |
| `mypy .` | `pyright` |
| `pytest -q` | Commands through `nox` / `tox` |

Also set the minimum Python version, and whether you use a `src/` or a flat layout.

### 2. "Always do after implementing" in `.claude/agents/implementer.md`

Use the same commands as in CLAUDE.md. If only this part is out of date, the checks after implementation do nothing.

### Optional tuning

- **`.claude/agents/documenter.md`**: if your docstrings use NumPy style, replace the template
- **`.claude/agents/test-runner.md`**: if you test through nox / tox, state the command to run
- **`.claude/skills/code-review/checklist.md`**: add your own conventions to §4 and §5
- **`model:` in each agent**: lower it to save cost (see the next section)

---

## Models and cost

Each definition sets a model suited to its role.

| Agent | Model | Effort | Why |
| --- | --- | --- | --- |
| `debugger` / `reviewer` | sonnet | high | Judgment quality decides the outcome |
| `implementer` / `test-author` / `librarian` | sonnet | medium | The steps are well defined |
| `documenter` | sonnet | low | It transcribes facts from the code |
| `test-runner` | haiku | default | It only summarizes output |

The main session is meant to run on Opus, and that is where you direct the work. To get better results from `debugger` and `reviewer`, change `model:` to `opus` in those two.

To change the model for all subagents at once, use `~/.claude/settings.json`:

```json
{
  "env": {
    "CLAUDE_CODE_SUBAGENT_MODEL": "sonnet",
    "CLAUDE_CODE_SUBAGENT_MODEL_FORCE": "1"
  }
}
```

With `FORCE` set, the `model:` in each definition is ignored and overridden. Leave `FORCE` out to keep the settings in the definitions.

---

## Usage

### Agents

As the orchestrator, name the agent you want with `@`. If you only mention an agent in plain language, Claude decides whether to delegate, and it's no longer clear who is in charge.

```text
@agent-implementer Implement the plan I approved.
@agent-reviewer Review these changes.
```

Independent work can run in parallel:

```text
Investigate the auth, database and API modules in parallel, one subagent each.
```

The full cycle is described under "One development cycle" in [SETUP.md](./SETUP.md).

### Skills

Call a skill directly with `/skill-name`, such as `/code-review src`. If you're not sure which to use, ask `/dev-skills`: it picks the right one of the 20 child skills or runs several in sequence.

---

## Troubleshooting

**Agents don't appear when typing `@`**
This happens right after creating the `agents` directory. Restart Claude Code. Also check that the files are in the right place (`~/.claude/agents/` or `<project>/.claude/agents/`) and that the front matter is closed with `---`.

**Work isn't delegated to the agent you expected**
Claude decides from the `description`. State specifically when to use the agent, and add wording such as "Use proactively when ..." for agents you want used often. To be certain, name the agent with `@`.

**A warning at startup says the descriptions are too long**
The `description`s of all agents add up to more than 15,000 tokens. Move details into the body and keep each `description` to one or two sentences on when to use the agent.

**A subagent edited files it was told not to touch**
Instructions such as "don't touch tests/" are promises made in the prompt, not guarantees. To enforce them, add a `PreToolUse` hook to the front matter that blocks writes to the target paths with exit code 2 (see SETUP.md for an example). Start without hooks, and add them only for roles that have actually overstepped.

**Token usage is higher than expected**
Subagent reports are returned to the main conversation, so running many agents that return detailed reports uses up the context you meant to save. Limit parallel runs to independent research, and to a few agents at a time (the default limits are 20 at once and 3 levels of nesting).

**A subagent doesn't know the context**
Subagents that aren't forks don't inherit the conversation; they start with a clean context. Spell out what they need in your request, or put lasting context in `CLAUDE.md`.

---

## Building up project knowledge

`reviewer` and `librarian` are set to `memory: project`. What they learn is kept in `.claude/agent-memory/<agent-name>/` and used across conversations.

Commit the folder to carry it across machines.

```bash
git add .claude/agent-memory
```

Asking them explicitly at the end of a piece of work helps it build up faster:

```text
@agent-reviewer Record the project-specific patterns you found in your memory.
```

---

## Uninstalling

Agents and skills you added yourself are left in place. For a personal install, run this in `~` instead of the project.

```bash
rm .claude/agents/{librarian,implementer,test-author,test-runner,debugger,reviewer,documenter}.md
rm -r .claude/skills/{dev-skills,code-review,security-check,perf-review,naming-review,test-gen,edge-case-finder,e2e-scenario,doc-gen,readme-update,changelog-writer,api-doc,refactor,type-strengthen,sql-optimize,deploy-checklist,rollback-guide,env-check,commit-msg,pr-description,task-breakdown}
```

This also deletes anything you added to the skills, such as in `checklist.md`. Remove `CLAUDE.md` and `.claude/agent-memory/` separately if you no longer need them.

---

## Repository layout

```text
claude-agents-python/
├── README.md              This file (installation)
├── SETUP.md               Design rationale and workflow
├── CLAUDE.md.template     Template for project conventions
└── .claude/
    ├── settings.json      Permission settings (Windows .venv paths; not needed for installation)
    ├── agent-memory/      Notes from another project (don't copy)
    ├── agents/
    │   ├── librarian.md       Library selection and API research (writes no code)
    │   ├── implementer.md     Implementation (doesn't touch tests/)
    │   ├── test-author.md     Writes tests (doesn't touch implementation)
    │   ├── test-runner.md     Runs tests and summarizes results (read-only)
    │   ├── debugger.md        Root-cause analysis and minimal fixes
    │   ├── reviewer.md        Code review (read-only)
    │   └── documenter.md      Docstrings / README / CHANGELOG
    └── skills/
        └── <skill-name>/      SKILL.md and scripts/ (21 skills)
```
