import type { Highlighter, ThemedToken } from 'shiki';

let hl: Promise<Highlighter> | null = null;
const loaded = new Set<string>();

const EXT: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  vue: 'vue',
  svelte: 'svelte',
  json: 'json',
  jsonc: 'jsonc',
  json5: 'json5',
  md: 'markdown',
  mdx: 'mdx',
  css: 'css',
  scss: 'scss',
  sass: 'sass',
  less: 'less',
  html: 'html',
  htm: 'html',
  yml: 'yaml',
  yaml: 'yaml',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  py: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  rb: 'ruby',
  php: 'php',
  sql: 'sql',
  graphql: 'graphql',
  gql: 'graphql',
  toml: 'toml',
  xml: 'xml',
  svg: 'xml',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cs: 'csharp',
  tf: 'terraform',
  hcl: 'hcl',
  ini: 'ini',
  prisma: 'prisma',
  proto: 'proto',
};

const NAMES: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  '.env': 'dotenv',
};

export function langFor(path: string): string | null {
  const base = path.split('/').pop()!.toLowerCase();
  if (NAMES[base]) return NAMES[base];
  if (base.startsWith('.env')) return 'dotenv';
  if (base.startsWith('dockerfile')) return 'dockerfile';
  const ext = base.includes('.') ? base.split('.').pop()! : '';
  return EXT[ext] ?? null;
}

async function highlighter(): Promise<Highlighter> {
  if (!hl) {
    hl = import('shiki').then(({ createHighlighter }) => createHighlighter({ themes: ['github-dark-default'], langs: [] }));
  }
  return hl;
}

export type Tok = Pick<ThemedToken, 'content' | 'color' | 'fontStyle'>;

/** Tokenize lines of one language; returns null when the language isn't available. */
export async function tokenize(lines: string[], path: string): Promise<Tok[][] | null> {
  const lang = langFor(path);
  if (!lang || !lines.length) return null;
  const h = await highlighter();
  if (!loaded.has(lang)) {
    try {
      await h.loadLanguage(lang as Parameters<Highlighter['loadLanguage']>[0]);
      loaded.add(lang);
    } catch {
      return null;
    }
  }
  try {
    return h.codeToTokensBase(lines.join('\n'), { lang: lang as never, theme: 'github-dark-default' }) as Tok[][];
  } catch {
    return null;
  }
}
