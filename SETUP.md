# Subagent setup for solo Python development

A set of definitions that lets you stay the orchestrator and delegate the actual work to seven subagents. Installation is covered in [README.md](./README.md); this document explains the design and how to work with it.

## The seven roles and their models

| Agent | Role | May write to | Model (effort) |
| --- | --- | --- | --- |
| `librarian` | Library selection, API research, version compatibility | Its memory only | sonnet (medium) |
| `implementer` | Implementation (doesn't touch tests/) | Everything except tests/ | sonnet (medium) |
| `test-author` | Writing tests (doesn't touch the implementation) | tests/ only | sonnet (medium) |
| `test-runner` | Running tests and summarizing failures | Nothing | haiku |
| `debugger` | Root-cause analysis and minimal fixes | Anything | sonnet (high) |
| `reviewer` | Read-only review | Its memory only | sonnet (high) |
| `documenter` | Docstrings / README / CHANGELOG | Documentation | sonnet (low) |

The settings are deliberate. **Roles where judgment decides the outcome (debugger, reviewer) get high effort, roles with well-defined steps (implementer, test-author) get medium, and the role that only summarizes output (test-runner) gets haiku.** Run the main session on Opus and direct the work from there. To change models, see "Models and cost" in the README.

## Separating write access is the core of the design

What matters most here is not the division of roles itself but **who may write where**.

- `implementer` can't touch tests/ → no rewriting a test to make it pass
- `test-author` can't touch the implementation → no bending a test to fit the implementation
- `reviewer` and `test-runner` are read-only through `disallowedTools: Write, Edit` → findings and fixes don't get mixed up

Give everything to a single agent and these quietly blur. Splitting them means every decision that needs judgment comes back to you. That is what being the orchestrator means.

The first two are promises made in the prompt; the last is a tool restriction. They are not equally strong.

## One development cycle

```text
1. You: decide what to build (don't delegate this)
   ↓ if needed
2. @agent-librarian Compare HTTP clients for this use case.
   ↓ you choose what to adopt
3. Settle the approach in plan mode (Shift+Tab)
   ↓ you approve the plan
4. @agent-implementer Implement the plan I approved.
   ↓
5. @agent-test-author Write tests for the new feature.
   ↓
6. @agent-test-runner Run the tests.
   ↓ if something fails
7. @agent-debugger Fix this failure. → back to 6
   ↓ once everything passes
8. @agent-reviewer Review these changes.
   ↓ you decide which findings to act on
9. @agent-documenter Update the docstrings and README.
```

Type an agent's name after `@` to get suggestions. Naming agents explicitly with `@` is how you work as the orchestrator. If you only mention an agent in plain language, Claude decides whether to delegate, and it's no longer clear who is in charge.

## Running in parallel

Independent research benefits from running in parallel.

```text
Investigate the auth, database and API modules in parallel, one subagent each.
```

Subagent results are returned to the main conversation, though, so running many agents that return detailed reports uses up the context you meant to save. By default, up to 20 can run at once, nested up to 3 levels.

## Building up knowledge

`reviewer` and `librarian` are set to `memory: project`. What they learn is kept in `.claude/agent-memory/<agent-name>/` and used across conversations. Commit the folder to carry it across machines.

To use this deliberately, say something like this at the end of a piece of work:

```text
@agent-reviewer Record the project-specific patterns you found in this review in your memory.
```

## What to adjust

The definitions work as distributed, but align these with your environment.

1. **`CLAUDE.md`**: the toolchain commands. Change them to what you actually use (uv / poetry / pip, ruff / black + flake8, mypy / pyright, and so on)
2. **"Always do after implementing" in `implementer.md`**: use the same commands as above
3. **The docstring style in `documenter.md`**: replace it if you use NumPy style
4. **`test-runner.md`**: if you use nox or tox, state the command to run

## Enforcing constraints mechanically

Instructions such as "don't touch tests/" are promises made in the prompt, not guarantees. To enforce one, add a `PreToolUse` hook to the front matter that blocks writes to the target paths with exit code 2.

```yaml
hooks:
  PreToolUse:
    - matcher: "Edit|Write"
      hooks:
        - type: command
          command: "./scripts/deny-tests-dir.sh"
```

This repository doesn't include `deny-tests-dir.sh`; write it to suit your project. Start without hooks, and add them only for roles that have actually overstepped.

## Deliberately left out

- **planner**: the built-in Plan subagent and plan mode are enough. Deciding the approach is the part you should keep, and a dedicated agent would delegate too much
- **explorer**: the built-in Explore searches the codebase. `librarian` focuses on external libraries to avoid overlapping with it
