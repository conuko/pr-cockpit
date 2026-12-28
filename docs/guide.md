# PR Cockpit guide

How each part works. For the setup, see the [README](../README.md).

- [Filling the inbox](#filling-the-inbox)
- [Sections](#sections)
- [Pin, snooze, mute and filter](#pin-snooze-mute-and-filter)
- [Notifications](#notifications)
- [Reviewing](#reviewing)
- [Claude](#claude)
- [Automatic reviews](#automatic-reviews)
- [What a Claude run can do](#what-a-claude-run-can-do)
- [Keyboard](#keyboard)

## Filling the inbox

There are two ways, and you can mix them. Both are in Settings.

- **Repositories** (`owner/name`) show every open pull request of a repository, including those you have nothing to do with. Each repository is read and reviewed with one account: the first signed-in one that can read it, or the one you choose.
- **"Show every open PR that involves me"**, per account, covers every repository the account can see. You are involved if you opened the pull request, were asked to review it (directly or through a team), reviewed it, commented on it or were mentioned in it.

Every account you signed in to with `gh` can be used side by side. The inbox then shows which account a pull request is seen through and can filter by it. Your reviews and comments are posted as that account.

## Sections

| Section | What is in it |
|---|---|
| Re-review | You reviewed, and since then the author pushed real commits, replied to your threads or asked for another review. Merging the base branch alone does not count. |
| Needs your review | Requested from you or one of your teams, and not reviewed by you yet. |
| Your PRs: action needed | Your pull request has requested changes, failing checks, conflicts or new comments. |
| Ready to merge | Approved, checks green, no conflicts, not a draft. |
| Waiting on author | You reviewed, and nothing changed since. |
| Approved by you | Your latest review is an approval. It moves to Re-review when the pull request changes. |
| Your PRs: waiting | Your pull request waits for reviews. |
| Other open, Drafts | Everything else that is open. |
| Merged, Closed | The last 14 days, or what you set in Settings. **Load older** fetches 25 more at a time. |

Re-review and Needs your review are sorted by how long a pull request has waited for you, oldest first.

**Automated reviews under your name.** If a script or a scheduled agent posts reviews with your account, they would count as yours. Put a text in them that you can recognize, such as a hidden HTML comment, and enter it as the bot marker in Settings. They are then shown as an automated first pass. The default is `<!-- scheduled-pr-review`.

## Pin, snooze, mute and filter

- **Pin** (`p`) keeps a pull request at the top, whatever its state or age.
- **Snooze** (`s`) hides it for an hour, until tomorrow or Monday at 9:00, or until it changes. It comes back early when anything happens on it.
- **Mute** (`m`) hides it until you unmute it. Muted and snoozed pull requests never notify.

The filter takes plain text and these qualifiers: `author:`, `label:`, `repo:`, `base:`, `reviewer:`, `account:`, `is:draft`, `is:unread`, `is:mine`, `is:failing`, `is:requested`, `is:pinned`, `is:snoozed`, `is:muted`, `is:waiting`. Saved filters appear in the sidebar with their counts. A filter looks at the pull requests that are loaded, so load older ones to search further back.

## Notifications

There are two kinds, both in Settings:

- **Browser notifications** work while a PR Cockpit tab is open.
- **System notifications** come from the server and need no open tab. They use the macOS Notification Center, or `notify-send` on Linux.

You are told when a pull request needs your review or re-review, when one of yours gets changes requested or becomes ready to merge, and when one comes back from snooze.

## Reviewing

- **Pending comments** are also saved in your pending review on GitHub, so you can start on one side and finish on the other. You can turn that off in Settings. A comment that could not be saved to GitHub is marked "only here". Pending replies you wrote on GitHub stay there: submit that review on GitHub, or delete the reply first.
- **Suggested changes** work as on GitHub, and a Claude finding can come with one.
- **Your own reviews and comments** have a pencil to edit them. If the text changed on GitHub in the meantime, the edit is refused and nothing is overwritten.
- **Comments outside the diff** go into the review text with a link to their lines, because GitHub accepts line comments only inside the diff. The app says so before you add one.
- **Since your review** shows what the author changed since the commit you reviewed, also after a rebase or force push. That needs a local clone; without one you see the whole pull request. Files that changed after you marked them viewed say so.
- **Merging** happens on GitHub. The merge button opens it there.

## Claude

Claude runs through the `claude` command on your computer and your own plan. Nothing it writes is posted until you submit it.

| Feature | What you get |
|---|---|
| Summarize | What the pull request does, how risky it is and where to look. Kept until the next commit. |
| Since my review | What changed since your last review, and whether each of your comments was addressed. |
| Review: quick or full | Findings on their lines in the diff. You accept, edit or dismiss each one. Minor ones (P3) are folded away. Full is off for forks and for authors without write access. |
| Chat | One conversation per pull request. It can propose comments. |
| Explain failure | Reads the log of a failed check and the diff. Says whether the pull request caused it, and what to do. |

**A second review knows the first.** Claude gets the list of what earlier reviews found and what you did with it, and does not raise a posted or dismissed finding again. A quick review after new commits concentrates on what changed. Findings that are still open come along to the new review, and those whose problem is gone are marked as fixed.

**Your own way to review.** If you have a Claude Code skill named `pr-review` in `~/.claude/skills/`, reviews follow it. Otherwise they use the steps built into PR Cockpit.

**Model and effort.** You choose both next to each feature. The list of models comes from your installed `claude`. Settings holds the defaults.

**Cost.** The Spend page shows what the runs cost by day, kind, model and pull request.

![The spend page with the cost per day, kind, model and pull request](images/spend.webp)

**Local clones.** A review runs in a temporary worktree of your clone, which is removed afterwards. Your own files and branches stay as they are.

## Automatic reviews

PR Cockpit can prepare pull requests before you open them. It is off until you turn it on in **Settings**, because every run costs money or counts against your Claude plan.

| The pull request | What Claude prepares |
|---|---|
| Your review is requested by name, and you have not reviewed it yet | A summary and a quick review |
| You reviewed it, and it changed since | A re-review brief, and a quick review if there are new commits |

- **When:** 30 minutes after the last push, and once CI is done. CI that still runs after two hours no longer counts. PR Cockpit has to be running; what it missed is done after the next start.
- **Which ones are left out:** drafts, bots, muted and snoozed pull requests, requests that only name your team, and anything without activity for 30 days.
- **Which reviews still need a click:** those of forks, of authors without write access, and of repositories without a local clone. They get the summary or the brief only. The same goes for a commit whose run you cancelled or that failed twice, and after five automatic reviews of one pull request.
- **What it costs:** you set a daily limit. No automatic run starts once the day's automatic runs have reached it. The last one can go over it, because the cost of a run is only known at its end, and a run that is stopped halfway reports no cost.
- **What you see:** the inbox shows the result for the current commit, such as "1 P1 · 2 P2" or "3 of 4 addressed". Settings shows what runs, what waits and why.

The results stay on your computer, like those of a review you start yourself. Nothing is posted to GitHub.

## What a Claude run can do

A pull request holds text that other people wrote, and that text may try to steer Claude. So every run is limited:

- **Only your own settings count.** `.claude/`, `CLAUDE.md` and `.mcp.json` from the pull request are ignored. It can't add hooks, permissions or MCP servers.
- **Commands run in Claude Code's sandbox.** They can write only inside the folders of the run and have no network. If the sandbox is not available, the run fails instead of going on without it.
- **Git is read-only.** Options that would write files or start other programs are denied.
- **One exception for people with write access:** reviews of their pull requests may use the npm registry, to run the code health tool [Fallow](https://github.com/fallow-rs/fallow). It looks at the changed files as a whole, because the sandbox does not let it compare them with the target branch. Claude does that comparison.
- **No GitHub token, no MCP servers, no web access.** The description, checks and open threads are part of the prompt.
- **Runs end** after a time limit, an hour for reviews, and when the server stops. What a crash leaves behind is cleaned up at the next start.

This lowers the risk but does not remove it. Read what Claude proposes before you post it.

## Keyboard

Press `?` in the app for the full list. On Linux, use Ctrl instead of ⌘.

| Where | Keys |
|---|---|
| Everywhere | `⌘K` search and actions · `g i` inbox · `g s` settings |
| Inbox | `j` `k` move · `Enter` open · `o` open on GitHub · `p` pin · `s` snooze · `m` mute · `r` refresh · `/` filter |
| Pull request | `g c` conversation · `g k` checks · `g f` files · `c` chat · `n` `N` next and previous thread · `f` `F` next and previous finding · `x` resolve |
| Files | `j` `k` next and previous change · `]` `[` next and previous file · `v` viewed |

In a diff, `Tab` reaches the comment button of a file, `↑` and `↓` move it between the lines, and `Enter` opens the form.
