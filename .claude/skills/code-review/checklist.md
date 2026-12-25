# Code review checklist

The team conventions used by the `code-review` skill. They apply to every skill under `dev-skills`, and where a child skill's instructions conflict with this file, this file wins.

- **How to maintain it**: grow "§4 Team conventions" and "§5 Common findings" by adding findings from real reviews.
- **Severity levels**:
  - High: must not be merged (leads directly to outages, vulnerabilities or data corruption)
  - Medium: fix as a rule (clear harm to maintainability or performance)
  - Low: optional (preference or minor improvement)

---

## 1. Readability and maintainability
- [ ] Each function and class has a single responsibility (it does nothing its name doesn't cover)
- [ ] Functions are about 50 lines or fewer, with nesting of 4 levels or fewer. Early returns or extracting functions were considered for anything longer
- [ ] Names convey intent (no vague names such as `data` / `tmp` / `flag` / `info`)
- [ ] Booleans start with `is` / `has` / `can` or similar, with no double negatives (`!isNotX`)
- [ ] Magic numbers and magic strings are constants
- [ ] Comments explain "why" and agree with the code
- [ ] No unused code, debug output (`print` / `console.log`) or commented-out code is left
- [ ] No exceptions are swallowed (an empty `except` / `catch`, `except Exception: pass`)
- [ ] Changes to public APIs (signatures, return values, errors) come with an explanation of the impact on callers

## 2. Security (details in `security-check`)
- [ ] External input (requests, files, environment variables, external API responses) is validated before use
- [ ] Values are embedded into SQL, shell commands and HTML through placeholders, argument lists and escaping
- [ ] Authorization is checked (passing another user's ID doesn't fetch or update their data)
- [ ] No secrets in code, logs, error messages or test data
- [ ] New dependencies have been checked for maintenance status and known vulnerabilities
- [ ] Error responses don't return stack traces or internal details

## 3. Performance (details in `perf-review` / `sql-optimize`)
- [ ] No database or API calls inside loops (N+1). Batch fetching is used where needed
- [ ] Complexity holds up as data grows (searches in nested loops are replaced with a dict / set / index)
- [ ] List queries have pagination or a limit
- [ ] The WHERE / JOIN / ORDER BY columns of new queries are indexed (or there is a reason they needn't be)
- [ ] Heavy processing and external calls have timeouts and a retry policy

## 4. Team conventions
> Add findings raised repeatedly in reviews here. Give each a one-line reason (conventions without reasons wither).

| # | Convention | Reason | Added |
|---|---|---|---|
| T-01 | e.g. Store dates and times in UTC and convert time zones only for display | e.g. Prevents inconsistencies between servers and across DST | YYYY-MM-DD |
| T-02 | e.g. Inject external API clients through an interface | e.g. So that tests can swap in a fake | YYYY-MM-DD |

## 5. Common findings
> Record findings that came up often in past reviews as "Before → After". `code-review` reports code matching these patterns first.

### P-01 Example: swallowed exceptions
- **How to spot it**: `except Exception:` directly followed by `pass` or `return None`
- **Problem**: the cause of failures can no longer be traced
- **How to fix it**: narrow it to the exception types you expect. Log and re-raise, or convert to a type the caller can act on

### P-02 Example: missing boundary tests
- **How to spot it**: the tests for a branch `if x > N` don't include both N and N+1
- **Problem**: off-by-one errors slip through
- **How to fix it**: list the boundary values with `edge-case-finder` and turn them into parametrized tests

### P-03: Exclusion patterns that match partially
- **How to spot it**: `exclude_also` / `exclude_lines` in coverage, or exclusions for lint or type checks, contain a regular expression not anchored to the line with `^` / `$` (e.g. `'\.\.\.'`)
- **Problem**: it matches lines it wasn't meant to. If it matches a `def` line such as `def f(x: tuple[str, ...]):`, the whole function body is excluded from measurement and coverage looks higher than it is
- **How to fix it**: anchor the start and end of the line (e.g. `'^\s*\.\.\.\s*$'`). After adding or changing one, check which lines are actually excluded

### P-04: Duplicated normalization into an enum
- **How to spot it**: several `__post_init__` methods or validators contain the same "if it's a `str`, convert it with `Enum.parse` / `Enum(...)`" code
- **Problem**: the accepted notation (whitespace, case) and error messages drift apart from place to place
- **How to fix it**: put the conversion in one class method on the enum (e.g. `coerce(value: E | str | None)`) and call it everywhere

## 6. Tests (details in `test-gen` / `edge-case-finder`)
- [ ] The changed behavior has tests (happy path, boundary values, error cases)
- [ ] Tests don't depend on the outside world (time, randomness, network, a real database), or pin it down
- [ ] Test names say what they check
- [ ] Expected values aren't just copied from current behavior (don't lock bugs in as the spec)

## 7. Change management (details in `commit-msg` / `pr-description` / `changelog-writer`)
- [ ] Each PR has a single purpose (no refactoring mixed with new features)
- [ ] Commit messages follow Conventional Commits
- [ ] Breaking changes are marked with `!` / `BREAKING CHANGE:` and treated as SemVer MAJOR
- [ ] Changes to configuration, environment variables and dependencies are reflected in the README and `.env.example`

---

## Revision history
This file is versioned as part of the `code-review` skill (new conventions are MINOR, wording fixes are PATCH).

| Date | code-review version | Changes |
|---|---|---|
| 2026-10-13 | 1.1.0 | First version (three angles, tests, change management, and space for team conventions and finding patterns) |
| 2026-10-13 | 1.2.0 | Added P-03 (exclusion patterns that match partially) and P-04 (duplicated normalization into an enum) to §5 |
