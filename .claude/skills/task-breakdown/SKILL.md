---
name: task-breakdown
description: Breaks a large task into subtasks, validates them and turns them into issues (output as Markdown or gh commands). Use for "break down this task", "split this into issues" or "/task-breakdown".
metadata:
  version: "1.0.0"
---

# task-breakdown

## Overview
Breaks a large task (epic) into subtasks sized so that one issue = one PR. Claude does the breakdown itself (what to build, in what order) from the requirements and the codebase. The script takes the result as JSON, validates **task size, acceptance criteria and dependency cycles**, and prints it as issues.

## When to use
- Before starting a new feature, estimating, sprint planning
- `/task-breakdown <task description or requirements file>`

## Steps
1. Read the requirements. If anything is unclear (out-of-scope items, non-functional requirements, deadlines), ask the user first.
2. Claude looks at the related code, breaks the task down along these lines and writes `tasks.json`.
   - Leaf tasks take one day (8h) or less and can be reviewed as a unit
   - Each task has at least one **acceptance criterion**
   - Dependencies are given as IDs in `depends_on` (e.g. in the order DB → API → UI)
3. Run the script below as `scripts/task_breakdown.py`. If there are validation errors, redo the breakdown.
4. Show the output (Markdown or `gh issue create` commands) to the user. Create issues **only after the user confirms**.

Input JSON format:
```json
{
  "id": "EPIC", "title": "Export order history as CSV", "estimate_h": 0,
  "acceptance": ["A CSV for a chosen date range can be downloaded"],
  "children": [
    {"id": "T1", "title": "Add a date range condition to the order history query", "estimate_h": 4,
     "acceptance": ["Orders outside the range are not included"], "labels": ["backend"]},
    {"id": "T2", "title": "CSV export API", "estimate_h": 6, "depends_on": ["T1"],
     "acceptance": ["Content-Type is text/csv", "100,000 rows within 5 seconds"]}
  ]
}
```

## Design (OOP)
```mermaid
classDiagram
    class Task {+id +title +estimate_h +acceptance +depends_on +labels +children +is_leaf +total_estimate() +walk() +from_dict(d)$}
    Task o-- Task : children
    class TaskRule {<<abstract>> +validate(root) list~str~}
    TaskRule <|-- LeafSizeRule
    TaskRule <|-- AcceptanceCriteriaRule
    TaskRule <|-- UniqueIdRule
    TaskRule <|-- DependencyRule
    TaskValidator o-- TaskRule
    class IssueRenderer {<<abstract>> +render(root) str}
    IssueRenderer <|-- MarkdownIssueRenderer
    IssueRenderer <|-- GhCliRenderer
```
- **Composite pattern**: epics and subtasks share the same `Task` type, so totals and traversal are handled uniformly by recursion.
- Dependency cycles are detected with a topological sort (Kahn's algorithm), which also produces the **working order**.
- The output format is switched with a **Strategy** (`IssueRenderer`).

## Implementation (helper script: scripts/task_breakdown.py)
```python
#!/usr/bin/env python3
"""task-breakdown helper script: validates a task breakdown (JSON) and prints it as issues."""

from __future__ import annotations

import argparse
import json
import shlex
import sys
from abc import ABC, abstractmethod
from collections import Counter, deque
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

__version__ = "1.0.0"


@dataclass
class Task:
    id: str
    title: str
    estimate_h: float = 0
    acceptance: list[str] = field(default_factory=list)
    depends_on: list[str] = field(default_factory=list)
    labels: list[str] = field(default_factory=list)
    children: list[Task] = field(default_factory=list)

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> Task:
        return cls(
            id=str(d["id"]),
            title=d["title"],
            estimate_h=float(d.get("estimate_h", 0)),
            acceptance=list(d.get("acceptance", [])),
            depends_on=[str(x) for x in d.get("depends_on", [])],
            labels=list(d.get("labels", [])),
            children=[cls.from_dict(c) for c in d.get("children", [])],
        )

    @property
    def is_leaf(self) -> bool:
        return not self.children

    def walk(self) -> Iterator[Task]:
        yield self
        for child in self.children:
            yield from child.walk()

    def leaves(self) -> list[Task]:
        return [t for t in self.walk() if t.is_leaf]

    def total_estimate(self) -> float:
        return self.estimate_h if self.is_leaf else sum(c.total_estimate() for c in self.children)


class TaskRule(ABC):
    @abstractmethod
    def validate(self, root: Task) -> list[str]: ...


class UniqueIdRule(TaskRule):
    def validate(self, root: Task) -> list[str]:
        dup = [i for i, n in Counter(t.id for t in root.walk()).items() if n > 1]
        return [f"Duplicate IDs: {', '.join(dup)}"] if dup else []


class LeafSizeRule(TaskRule):
    def __init__(self, max_hours: float = 8) -> None:
        self.max_hours = max_hours

    def validate(self, root: Task) -> list[str]:
        errors = []
        for t in root.leaves():
            if t.estimate_h <= 0:
                errors.append(f"{t.id}: no estimate is set")
            elif t.estimate_h > self.max_hours:
                errors.append(
                    f"{t.id}: the estimate of {t.estimate_h}h exceeds the limit of {self.max_hours}h. Break it down further"
                )
        return errors


class AcceptanceCriteriaRule(TaskRule):
    def validate(self, root: Task) -> list[str]:
        return [f"{t.id}: no acceptance criteria (acceptance)" for t in root.leaves() if not t.acceptance]


class DependencyRule(TaskRule):
    """Detects unknown dependencies and dependency cycles. If all is well, keeps the working order in order."""

    def __init__(self) -> None:
        self.order: list[str] = []

    def validate(self, root: Task) -> list[str]:
        leaves = {t.id: t for t in root.leaves()}
        errors = [
            f"{t.id}: dependency {d} does not exist (only leaf tasks can be specified)"
            for t in leaves.values()
            for d in t.depends_on
            if d not in leaves
        ]
        if errors:
            return errors
        indegree = {i: len(t.depends_on) for i, t in leaves.items()}
        dependents: dict[str, list[str]] = {i: [] for i in leaves}
        for t in leaves.values():
            for d in t.depends_on:
                dependents[d].append(t.id)
        queue = deque(i for i, n in indegree.items() if n == 0)
        order = []
        while queue:
            current = queue.popleft()
            order.append(current)
            for nxt in dependents[current]:
                indegree[nxt] -= 1
                if indegree[nxt] == 0:
                    queue.append(nxt)
        if len(order) != len(leaves):
            cyclic = sorted(set(leaves) - set(order))
            return [f"Dependency cycle: {', '.join(cyclic)}"]
        self.order = order
        return []


class TaskValidator:
    def __init__(self, rules: list[TaskRule]) -> None:
        self.rules = rules

    def validate(self, root: Task) -> list[str]:
        return [e for r in self.rules for e in r.validate(root)]


class IssueRenderer(ABC):
    @abstractmethod
    def render(self, root: Task, order: list[str]) -> str: ...

    @staticmethod
    def body(task: Task, root: Task) -> str:
        lines = [f"Parent task: {root.title}", "", "## Acceptance criteria"] + [
            f"- [ ] {a}" for a in task.acceptance
        ]
        if task.depends_on:
            lines += ["", "## Dependencies", *[f"- {d}" for d in task.depends_on]]
        lines += ["", f"Estimate: {task.estimate_h:g}h"]
        return "\n".join(lines)


class MarkdownIssueRenderer(IssueRenderer):
    def render(self, root: Task, order: list[str]) -> str:
        by_id = {t.id: t for t in root.leaves()}
        out = [
            f"# {root.title}",
            "",
            f"Total estimate: {root.total_estimate():g}h / {len(by_id)} subtasks",
            "",
            "## Working order",
            " → ".join(order),
        ]
        for n, tid in enumerate(order, 1):
            t = by_id[tid]
            labels = f" `{'` `'.join(t.labels)}`" if t.labels else ""
            out += ["", f"### {n}. [{t.id}] {t.title}{labels}", "", self.body(t, root)]
        return "\n".join(out)


class GhCliRenderer(IssueRenderer):
    """Prints `gh issue create` commands (doesn't run them)."""

    def render(self, root: Task, order: list[str]) -> str:
        by_id = {t.id: t for t in root.leaves()}
        cmds = ["# Review the contents before running this", "set -euo pipefail"]
        for tid in order:
            t = by_id[tid]
            label_args = "".join(f" --label {shlex.quote(l)}" for l in t.labels)
            cmds.append(
                f"gh issue create --title {shlex.quote(f'[{t.id}] {t.title}')} "
                f"--body {shlex.quote(self.body(t, root))}{label_args}"
            )
        return "\n".join(cmds)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tasks", type=Path, help="JSON file with the task breakdown")
    parser.add_argument("--format", choices=["markdown", "gh"], default="markdown")
    parser.add_argument("--max-hours", type=float, default=8)
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    try:
        root = Task.from_dict(json.loads(args.tasks.read_text(encoding="utf-8")))
    except (json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
        print(f"The input JSON is invalid: {exc}", file=sys.stderr)
        return 2
    dependency_rule = DependencyRule()
    errors = TaskValidator(
        [UniqueIdRule(), LeafSizeRule(args.max_hours), AcceptanceCriteriaRule(), dependency_rule]
    ).validate(root)
    if errors:
        print("## Validation errors (redo the breakdown)", file=sys.stderr)
        print("\n".join(f"- {e}" for e in errors), file=sys.stderr)
        return 1
    renderer: IssueRenderer = GhCliRenderer() if args.format == "gh" else MarkdownIssueRenderer()
    print(renderer.render(root, dependency_rule.order))
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## Output format
- `--format markdown`: epic overview, total estimate, working order, and each subtask (acceptance checklist, dependencies, estimate)
- `--format gh`: a series of `gh issue create` commands (the user reviews them before running)

## Constraints and notes
- Estimates are Claude's guesses and need adjusting with the team's actual figures.
- Dependencies can only be set between leaf tasks (v1.0.0 doesn't support dependencies between epics).
- Creating issues writes to an external service. Don't do it without the user's explicit confirmation.

## Versioning (SemVer)
- MAJOR: incompatible changes to the input JSON schema or output format
- MINOR: new rules or output formats (Jira, etc.)
- PATCH: fixes to validation logic

| Version | Date | Changes |
|---|---|---|
| 1.0.0 | 2026-10-13 | Initial release (implemented by inference from the summary of an article) |
