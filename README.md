# PR Cockpit

Review GitHub pull requests from one place on your own computer, with Claude to help.

PR Cockpit sorts every open pull request by what it needs from you: a first review, a re-review, or nothing. You read the diff, comment, reply, resolve and submit right there. Claude can summarize a change, check whether your comments were addressed, review the code and explain a failed check. It never posts or merges anything for you.

> **This is a beta.** The features below are complete and tested, but few people have used them so far. If something breaks, please [open an issue](https://github.com/conuko/pr-cockpit/issues).

![The inbox, with pull requests grouped by what they need: pinned, re-review and needs your review](docs/images/inbox.webp)

## Try it without an account

The demo runs the real app on made-up pull requests. It needs no GitHub login, no Claude and no network once it is installed. You need [Node](https://nodejs.org) 24 or newer and [pnpm](https://pnpm.io/installation).

```bash
git clone https://github.com/conuko/pr-cockpit.git
```

```bash
cd pr-cockpit
```

```bash
pnpm install
```

```bash
pnpm demo
```

Open <http://127.0.0.1:4318>. Everything you change is gone when you stop it. Answers from "Claude" are prepared texts, and starting a new review is not possible, because that needs a real clone.

## Set it up

You need:

- **macOS or Linux.** On Windows, use WSL 2.
- **[Node](https://nodejs.org) 24 or newer** and **[pnpm](https://pnpm.io/installation)**.
- **[GitHub CLI](https://cli.github.com) 2.81.0 or newer**, signed in with `gh auth login`.
- **[Claude Code](https://code.claude.com/docs/en/setup)**, signed in with `claude auth login`. Only for the Claude features. It uses your Claude Code plan, so you need no API key.
- **On Linux, `bubblewrap` and `socat`** for the sandbox that Claude reviews and chat run in: `sudo apt-get install bubblewrap socat`.

Clone the repository as [above](#try-it-without-an-account), if you have not yet. Then, in its folder:

```bash
pnpm install
```

```bash
pnpm build
```

```bash
pnpm start
```

Open <http://127.0.0.1:4317> and go to **Settings**:

1. **Add the repositories you review**, as `owner/name`. Or turn on "Show every open PR that involves me" for an account, and skip the list.
2. **Check the project roots.** PR Cockpit looks there for your local clones. Claude reviews need one, and the chat reads more than the diff with one. Everything else works without.

To update, run `git pull`, then `pnpm install` and `pnpm build`, and restart the server.

## What you get

### Everything about a pull request on one page

A summary with the risky spots, what changed since your last review, which of your comments were addressed, and the findings of a Claude review. The conversation, commits and checks are below and beside it.

![A pull request with Claude's summary, the changes since the last review and the merge status](docs/images/pull-request.webp)

### Prepared before you open it

Turn on automatic reviews, and Claude summarizes and reviews the pull requests that wait for you while the server runs, again after new commits. You set a daily limit for the cost. The results stay on your computer until you post them. [How it decides](docs/guide.md#automatic-reviews)

### Reviews in the diff

Comments and Claude's findings sit on their lines. A finding becomes a pending comment once you accept it, and you can change the text first. "Since your review" shows only what is new, even after a force push.

![A diff with a comment thread and a Claude finding on their lines](docs/images/files.webp)

### Failed checks, explained

Claude reads the log and the diff, and says whether the pull request caused the failure, with the evidence and a likely fix.

![A failed end-to-end check with Claude's explanation](docs/images/checks.webp)

### Questions about the code

The chat knows the pull request and can read the code in your clone. Comments it proposes go into your pending review with one click.

![The chat beside a diff, with a proposed review comment](docs/images/chat.webp)

There is more: pin, snooze and mute, saved filters, notifications, several GitHub accounts side by side, keyboard shortcuts for everything (press `?`), and a page that shows what Claude runs cost. The [guide](docs/guide.md) covers it all.

## Your data

- **It stays on your computer.** The server listens on 127.0.0.1 only and talks to GitHub and, if you use it, Claude. There is no telemetry.
- **Your GitHub token stays in the server.** It comes from `gh` when needed, is never stored by PR Cockpit and never reaches the browser or Claude.
- **Claude sees the pull request you ask about,** and the clone it reads. It runs in a sandbox, without your GitHub token. See [what a Claude run can do](docs/guide.md#what-a-claude-run-can-do).
- **State is one SQLite file,** `~/.local/state/pr-cockpit/db.sqlite`: settings, drafts, triage, and the results of Claude runs. Delete the folder to start over.

## Configuration

Almost everything is in **Settings**. These environment variables are read at start:

| Variable | Default | What it does |
|---|---|---|
| `COCKPIT_PORT` | `4317` | Port of the server. |
| `COCKPIT_STATE_DIR` | `~/.local/state/pr-cockpit` | Folder for the database. |
| `COCKPIT_DB` | `db.sqlite` in that folder | Path of the database. |
| `GITHUB_TOKEN` | not set | Use this one token instead of the GitHub CLI. It needs the `repo` and `read:org` scopes. |

## If something does not work

| You see | Do this |
|---|---|
| "No GitHub account" or an empty account list | Run `gh auth status`. Sign in with `gh auth login`, and update `gh` if it is older than 2.81.0. |
| A repository can't be added | The account needs access. For an organization with single sign-on, run `gh auth refresh` and authorize it. |
| "No local clone found" when a review starts | Add the folder above your clones to the project roots, or set the path beside the repository. |
| Claude reviews or chat fail at once on Linux | Install `bubblewrap` and `socat`. If that does not help, see [sandbox setup](https://code.claude.com/docs/en/sandbox-setup): Ubuntu 24.04 and newer can block it. |
| "Port 4317 is already in use" | A server is still running. Stop it, or set `COCKPIT_PORT` if another program uses the port. |

## Tech stack

Everything is written in [TypeScript](https://www.typescriptlang.org).

| Part | Built with |
|---|---|
| Server | [Node](https://nodejs.org) 24, which runs the TypeScript without a build step, and [Hono](https://hono.dev) 5 |
| Database | SQLite, through the `node:sqlite` module that comes with Node |
| GitHub | [Octokit](https://github.com/octokit) for the GraphQL and REST APIs, with the login of the GitHub CLI |
| Claude | The [Claude Code](https://code.claude.com/docs) CLI on your computer. [Zod](https://zod.dev) checks its answers. |
| Web app | [React](https://react.dev) 19, [Vite](https://vite.dev) 8 and [TanStack Query](https://tanstack.com/query) 5 |
| Look | [Tailwind CSS](https://tailwindcss.com) 4, with colors and icons from GitHub's [Primer](https://primer.style) |
| Code and text | [Shiki](https://shiki.style) highlights code, [react-markdown](https://github.com/remarkjs/react-markdown) and [DOMPurify](https://github.com/cure53/DOMPurify) show comments safely |
| Tests | [Vitest](https://vitest.dev) 5 |

## Development

```bash
pnpm dev
```

This starts the API on 127.0.0.1:4317 and the web app with hot reload on <http://127.0.0.1:5317>.

```bash
pnpm test
```

```bash
pnpm typecheck
```

The tests need no network and no login.

| Folder | What is in it |
|---|---|
| `server/` | The API and the database. `github/` talks to GitHub, `claude/` runs the CLI. |
| `web/` | The web app. |
| `shared/` | Types and helpers for both. |
| `demo/` | The made-up GitHub and Claude behind `pnpm demo`. The pictures here come from it. |
| `tests/` | Unit and route tests. |

## License

[MIT](LICENSE)
