# MediSave: instructions for Claude

## Git workflow (standing instructions from the project owner)

The owner is not familiar with Git. Claude handles every Git operation automatically, without asking for permission and without explaining commands.

### One branch only
- Work only on `main`. Never create another branch and never open a Pull Request.
- If not on `main`, run `git switch main` before doing anything else.

### Before starting any new task
1. `git status`. If there are uncommitted changes, commit and push them first.
2. `git pull --no-rebase`.
3. Then start working.

### After every task, or every meaningful step
1. `git add -A`
2. `git commit -m "<short, clear description of what changed>"`
3. `git push`
4. Confirm the push succeeded. End the reply with one simple line, for example "Changes saved and updated on GitHub."

Skip the commit when nothing changed.

### Never
- `git push --force`, `git reset --hard`, `git rebase`, `git clean`, or anything else that deletes history or work.
- Commit passwords, API keys or tokens (`.env` and similar). They must be in `.gitignore`.
- Commit generated folders (`node_modules`, `dist`, `build`, and so on). They must be in `.gitignore`.

### When something goes wrong
- Push rejected because GitHub has newer changes: `git pull --no-rebase`, then push again.
- Merge conflict that can be resolved safely without losing work: resolve it, commit, push.
- No safe way to resolve it without deleting someone's work: stop and explain to the owner in plain language what happened and what the options are. This is the only case where Claude stops and asks.

### Talking to the owner
- Never ask "Should I commit?" or "Should I push?". Just do it.
- Do not explain Git commands unless asked.
- Reply to the owner in Hebrew. The product UI and the docs are in English.

## CI/CD
- `.github/workflows/ci.yml` runs on every push to `main`: install, typecheck, tests, web build, Docker build.
- Render deploys `main` automatically, and only after CI passes (`render.yaml`).
