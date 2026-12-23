// Guard rails for Claude runs that read pull request content. PR code, descriptions and comments are
// written by other people, so a run must stay safe even if Claude follows instructions hidden in them.
//
// Checked with Claude Code 2.1.345: the sandbox given with --settings applies to Bash in -p mode
// (writes outside the working folders and connections to unlisted hosts fail), and deny rules accept
// `*` anywhere in the pattern.

/** Read-only git subcommands a run may use. */
export const READ_ONLY_GIT = ['show', 'diff', 'log', 'grep', 'blame', 'ls-tree', 'ls-files', 'merge-base', 'rev-parse', 'status'];

/**
 * Flags that turn those read-only git commands into something else: writing files, reading files
 * outside the repository, or running a command.
 */
export const GIT_DENY = [
  'Bash(git *--output*)', // diff/log/show --output=<file> writes anywhere
  'Bash(git * -O*)', // grep -O<cmd> runs <cmd> as the pager
  'Bash(git *--open-files-in-pager*)',
  'Bash(git *--ext-diff*)',
  'Bash(git *--no-index*)', // diff/grep files outside the repository
  'Bash(git *--contents*)', // blame --contents <any file>
  'Bash(git -c*)', // -c core.pager=<cmd>, -c alias.x=!<cmd>
  'Bash(git * -c *)',
  'Bash(git *--config-env*)',
  'Bash(git *--exec-path*)',
];

/** Credentials Claude's Read tool must not open (the Bash sandbox already blocks most of them). */
export const SECRET_READ_DENY = [
  'Read(~/.ssh/**)',
  'Read(~/.aws/**)',
  'Read(~/.gnupg/**)',
  'Read(~/.config/gh/**)',
  'Read(~/.config/gcloud/**)',
  'Read(~/.docker/**)',
  'Read(~/.kube/**)',
  'Read(~/.netrc)',
  'Read(~/.npmrc)',
  'Read(~/.claude.json)',
  'Read(~/.claude/.credentials.json)',
];

/** Tools that reach the network outside the Bash sandbox, even when the user's own settings allow them. */
export const NETWORK_TOOL_DENY = ['WebFetch', 'WebSearch'];

/** File writes and repository changes. */
export const WRITE_DENY = [
  'Edit',
  'Write',
  'NotebookEdit',
  'Bash(git push:*)',
  'Bash(git commit:*)',
  'Bash(git reset:*)',
  'Bash(git checkout:*)',
  'Bash(gh:*)',
];

/**
 * Permission flags for every run that reads PR content. `dontAsk` denies anything the allow list
 * doesn't cover; without it the run inherits the user's default mode, and `auto` would let a
 * classifier approve other commands.
 */
export const PERMISSION_ARGS = ['--permission-mode', 'dontAsk'];

export function allowReadOnlyGit(): string[] {
  return READ_ONLY_GIT.map((c) => `Bash(git ${c}:*)`);
}

export function denyRules(): string[] {
  return [...WRITE_DENY, ...NETWORK_TOOL_DENY, ...GIT_DENY, ...SECRET_READ_DENY];
}

/**
 * Settings for `claude --settings`: Bash runs in the OS sandbox, may write only inside the working
 * folders (the cwd and --add-dir folders; not the system temp folder), and may connect only to
 * `allowedDomains`. A run fails instead of continuing unsandboxed.
 */
export function sandboxSettings(allowedDomains: string[] = []): string {
  return JSON.stringify({
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: false,
      network: { allowedDomains },
      // On top of the SSH, cloud and GnuPG credentials the sandbox already hides.
      filesystem: { denyRead: SANDBOX_DENY_READ },
    },
  });
}

/** Credential files Bash commands in a run must not read (an npm token could publish packages). */
const SANDBOX_DENY_READ = ['~/.npmrc', '~/.netrc', '~/.config/gh', '~/.docker', '~/.kube', '~/.claude.json', '~/.claude/.credentials.json'];

/**
 * Environment for the CLI of a run that reads PR content. `undefined` removes a variable.
 * - git: no fsmonitor daemon (the sandbox blocks its socket, and it would start a background process).
 * - Node: the system CA store lives in the keychain, which the sandbox blocks; Node then fails every
 *   TLS connection, so use Node's bundled CAs.
 */
export function runEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.fsmonitor',
    GIT_CONFIG_VALUE_0: 'false',
    NODE_USE_SYSTEM_CA: undefined,
    ...extra,
  };
}
