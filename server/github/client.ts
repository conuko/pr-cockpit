// GitHub clients, one per signed-in gh account. Tokens stay on the server.
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { graphql as octoGraphql } from '@octokit/graphql';
import { Octokit } from '@octokit/rest';
import { db } from '../db.ts';
import { httpError } from '../errors.ts';

const HOST = 'github.com';
/** Account key used when GITHUB_TOKEN is set: then every repository uses that one token. */
export const ENV_ACCOUNT = 'GITHUB_TOKEN';

export interface GhAccount {
  login: string;
  active: boolean;
}

export interface RateLimit {
  remaining: number;
  limit: number;
  resetAt: string;
}

const execAsync = promisify(execFile);
const ACCOUNTS_TTL_MS = 60_000;
let accountsCache: { at: number; list: GhAccount[] } | null = null;
let accountsRefresh: Promise<void> | null = null;
let accountsProblem: string | null = null;

/** What to do about `gh auth status` giving no list of accounts. `gh auth status --json` came with gh 2.81.0. */
export function ghProblem(err: { code?: unknown; stderr?: unknown }): string {
  if (err.code === 'ENOENT') return 'The GitHub CLI (`gh`) was not found on PATH. Install it from https://cli.github.com, then run `gh auth login`. Or set GITHUB_TOKEN.';
  if (/unknown flag/i.test(String(err.stderr ?? ''))) return 'Your GitHub CLI is too old: PR Cockpit needs gh 2.81.0 or newer. Update it, then restart.';
  return 'No GitHub account: run `gh auth login` or set GITHUB_TOKEN.';
}

function parseAccounts(out: string): GhAccount[] {
  const hosts = JSON.parse(out).hosts as Record<string, { login: string; active: boolean; state: string }[]>;
  const list = (hosts[HOST] ?? []).filter((a) => a.state === 'success').map((a) => ({ login: a.login, active: a.active }));
  return list.sort((a, b) => Number(b.active) - Number(a.active));
}

function setAccounts(list: GhAccount[]): void {
  // An account that signed out or in again needs a new token.
  const keep = new Set(list.map((a) => a.login));
  for (const login of [...tokens.keys()]) if (!keep.has(login)) forgetAccount(login);
  accountsCache = { at: Date.now(), list };
}

/**
 * Accounts signed in with `gh auth login`, the active one first. `gh auth status` takes about a
 * second, so only the very first call waits for it; later calls get the cached list and refresh it
 * in the background.
 */
export function listAccounts(): GhAccount[] {
  if (process.env.GITHUB_TOKEN) return [{ login: ENV_ACCOUNT, active: true }];
  // Signed out: ask again right away, so that `gh auth login` and a reload are enough.
  if (!accountsCache || (!accountsCache.list.length && Date.now() - accountsCache.at > 5_000)) {
    let list: GhAccount[] = [];
    try {
      list = parseAccounts(execFileSync('gh', ['auth', 'status', '--json', 'hosts'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
      accountsProblem = null;
    } catch (err) {
      // gh exits non-zero when one of several accounts has a problem, but still prints the list.
      try {
        list = parseAccounts(String((err as { stdout?: unknown }).stdout ?? ''));
      } catch {
        accountsProblem = ghProblem(err as { code?: unknown; stderr?: unknown });
      }
    }
    setAccounts(list);
    return list;
  }
  if (Date.now() - accountsCache.at > ACCOUNTS_TTL_MS && !accountsRefresh) {
    accountsRefresh = execAsync('gh', ['auth', 'status', '--json', 'hosts'], { encoding: 'utf8', timeout: 20_000 })
      .then(({ stdout }) => setAccounts(parseAccounts(stdout)))
      .catch((err: { stdout?: string }) => {
        // gh exits non-zero when one of several accounts has a problem, but still prints the list.
        try {
          setAccounts(parseAccounts(err.stdout ?? ''));
        } catch {
          if (accountsCache) accountsCache.at = Date.now();
        }
      })
      .finally(() => {
        accountsRefresh = null;
      });
  }
  return accountsCache.list;
}

/** Error for a request that needs GitHub while no account is signed in. */
export function noAccountError(): Error {
  return httpError(503, accountsProblem ?? ghProblem({}));
}

export function defaultAccount(): string {
  const a = listAccounts()[0];
  if (!a) throw noAccountError();
  return a.login;
}

const tokens = new Map<string, string>();

/** Drop an account's token and clients, so the next request reads a fresh token from gh. */
export function forgetAccount(account: string): void {
  tokens.delete(account);
  clients.delete(account);
}

export function tokenFor(account: string): string {
  if (account === ENV_ACCOUNT && process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  const cached = tokens.get(account);
  if (cached) return cached;
  try {
    const t = execFileSync('gh', ['auth', 'token', '--hostname', HOST, '--user', account], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    tokens.set(account, t);
    return t;
  } catch (err) {
    throw new Error(`No GitHub token for ${account}: run \`gh auth login\` for that account. ${(err as Error).message}`);
  }
}

export interface Client {
  account: string;
  graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
  rest: Octokit;
  rateLimit: RateLimit;
}

const clients = new Map<string, Client>();

export function client(account: string): Client {
  const existing = clients.get(account);
  if (existing) return existing;
  const token = tokenFor(account);
  const gql = octoGraphql.defaults({ headers: { authorization: `token ${token}` } });
  // A revoked or rotated token (gh auth refresh, a new login) fails with 401: forget it, so the
  // next request reads the current one instead of failing until the server restarts.
  const onError = (err: unknown) => {
    if ((err as { status?: number }).status === 401 && clients.get(account) === c) forgetAccount(account);
    throw err;
  };
  const rest = new Octokit({ auth: token, userAgent: 'pr-cockpit' });
  rest.hook.error('request', onError);
  const c: Client = {
    account,
    rateLimit: { remaining: 5000, limit: 5000, resetAt: '' },
    rest,
    graphql<T>(query: string, variables: Record<string, unknown> = {}) {
      return gql<T>(query, variables).then((res) => {
        const rl = (res as { rateLimit?: RateLimit }).rateLimit;
        if (rl) Object.assign(c.rateLimit, rl);
        return res;
      }, onError);
    },
  };
  clients.set(account, c);
  return c;
}

/**
 * The account that reads a repository: the one set for a tracked repository, else the account
 * whose search found it, else the active gh account.
 */
export function accountForRepo(repo: string): string {
  if (process.env.GITHUB_TOKEN) return ENV_ACCOUNT;
  const known = new Set(listAccounts().map((a) => a.login));
  const row = db.prepare('SELECT account FROM repos WHERE full_name = ?').get(repo) as { account: string | null } | undefined;
  if (row?.account && known.has(row.account)) return row.account;
  const seen = db.prepare('SELECT account FROM repo_accounts WHERE full_name = ?').get(repo) as { account: string } | undefined;
  if (seen && known.has(seen.account)) return seen.account;
  return defaultAccount();
}

export function forRepo(repo: string): Client {
  return client(accountForRepo(repo));
}

/** First signed-in account that can read the repository, the active one tried first. */
export async function findAccountFor(repo: string): Promise<string | null> {
  const { owner, name } = splitRepo(repo);
  for (const a of listAccounts()) {
    try {
      await client(a.login).rest.repos.get({ owner, repo: name });
      return a.login;
    } catch {
      // not visible to this account
    }
  }
  return null;
}

export function splitRepo(fullName: string): { owner: string; name: string } {
  const [owner, name] = fullName.split('/');
  if (!owner || !name) throw httpError(400, `Invalid repo name: ${fullName}`);
  return { owner, name };
}
