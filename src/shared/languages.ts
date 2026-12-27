/** The languages that Code knows by name. Colours in the editor come from CodeMirror, which knows many more. To add one, add it here, and for new projects in src/server/starters.ts. */
export interface Language {
  id: string; name: string;
  /** Two letters and a colour, for its badge. */
  sign: string; color: string;
  /** Its files. The first ending is given to new scripts. */
  ends: string[];
  /** How a single file is run; {} is the file. */
  run?: string;
  /** The program that is needed for that. */
  tool?: string;
  /** Files at the top of a folder that say the project is written in it. */
  marks?: string[];
  /** The program that understands it, for mistakes and suggestions. It is described in src/server/helpers.ts. */
  helper?: 'typescript' | 'go';
}
export const LANGUAGES: Language[] = [
  { id: 'typescript', name: 'TypeScript', sign: 'TS', color: '#3178c6', ends: ['ts', 'mts', 'cts', 'tsx'], run: 'node {}', tool: 'node', marks: ['tsconfig.json'], helper: 'typescript' },
  { id: 'go', name: 'Go', sign: 'Go', color: '#07849f', ends: ['go'], run: 'go run {}', tool: 'go', marks: ['go.mod'], helper: 'go' },
  { id: 'python', name: 'Python', sign: 'Py', color: '#8a6414', ends: ['py'], run: 'python3 {}', tool: 'python3', marks: ['pyproject.toml', 'requirements.txt', 'setup.py', 'main.py'] },
  { id: 'rust', name: 'Rust', sign: 'Rs', color: '#a4502a', ends: ['rs'], tool: 'cargo', marks: ['Cargo.toml'] },
  { id: 'swift', name: 'Swift', sign: 'Sw', color: '#cf4f27', ends: ['swift'], run: 'swift {}', tool: 'swift', marks: ['Package.swift'] },
  { id: 'ruby', name: 'Ruby', sign: 'Rb', color: '#b3303c', ends: ['rb'], run: 'ruby {}', tool: 'ruby', marks: ['Gemfile'] },
  { id: 'java', name: 'Java', sign: 'Ja', color: '#a85a1c', ends: ['java'], run: 'java {}', tool: 'java', marks: ['pom.xml', 'build.gradle', 'build.gradle.kts'] },
  { id: 'php', name: 'PHP', sign: 'Ph', color: '#6169a8', ends: ['php'], run: 'php {}', tool: 'php', marks: ['composer.json'] },
  { id: 'javascript', name: 'JavaScript', sign: 'JS', color: '#87730d', ends: ['js', 'mjs', 'cjs', 'jsx'], run: 'node {}', tool: 'node', marks: ['package.json'], helper: 'typescript' },
  { id: 'shell', name: 'Shell', sign: 'sh', color: '#61586e', ends: ['sh', 'bash', 'zsh'], run: 'bash {}', tool: 'bash' },
  { id: 'lua', name: 'Lua', sign: 'Lu', color: '#3a4fa3', ends: ['lua'], run: 'lua {}', tool: 'lua' },
  { id: 'perl', name: 'Perl', sign: 'Pl', color: '#476a8a', ends: ['pl'], run: 'perl {}', tool: 'perl' },
];
const endOf = (file: string) => /[^/]\.(\w+)$/.exec(file)?.[1]?.toLowerCase() ?? '';
export const languageOf = (file: string) => { const end = endOf(file); return LANGUAGES.find((l) => l.ends.includes(end)) ?? null; };
export const languageBy = (id: string | null) => LANGUAGES.find((l) => l.id === id) ?? null;

/** For a shell, whatever is in the name. */
export const quoted = (text: string) => (/^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);
/** What runs one file, seen from the folder it is run in. Null when it cannot be run by itself. */
export function commandFor(file: string, folder: string, inGoModule = false): string | null {
  const language = languageOf(file);
  if (!language?.run || /\.(d\.ts|tsx|jsx)$/.test(file)) return null;
  let name = file.startsWith(`${folder}/`) ? file.slice(folder.length + 1) : file;
  if (name.startsWith('-')) name = `./${name}`;
  if (language.id === 'go' && inGoModule) { // the other files of its package belong to it
    const dir = name.includes('/') ? `./${name.slice(0, name.lastIndexOf('/'))}` : '.';
    return `go ${name.endsWith('_test.go') ? 'test' : 'run'} ${quoted(dir)}`;
  }
  return (file.endsWith('.zsh') ? 'zsh {}' : language.run).replace('{}', () => quoted(name));
}

const TEXT = /\.(txt|text|log|ya?ml|json[5c]?|jsonl|toml|ini|conf|cfg|env|properties|xml|plist|csv|tsv|html?|css|s[ac]ss|less|vue|svelte|astro|sql|graphql|gql|proto|c|h|cc|cpp|cxx|hpp|m|mm|cs|kt|kts|scala|dart|ex|exs|erl|hs|ml|clj|r|jl|zig|nim|fish|ps1|bat|tf|hcl|nix|lock|mod|sum|patch|diff|tex|rst|adoc|srt|vtt|gradle|cmake|mk|service|strings|entitlements|pbxproj)$/i;
const NAMES = /^(\.?(env|git(ignore|attributes|modules|config)|editorconfig|npmrc|nvmrc|prettierrc|eslintrc|babelrc|dockerignore|zshrc|zprofile|zshenv|bashrc|bash_profile|profile|vimrc|inputrc|node-version|python-version|tool-versions)(\..+)?|Dockerfile.*|Makefile|GNUmakefile|Procfile|Gemfile|Rakefile|Brewfile|Justfile|LICEN[SC]E|NOTICE|AUTHORS|CODEOWNERS|README|CHANGELOG)$/i;
/** Whether a file is a text to be edited, by its name. */
export const isText = (file: string) => { const name = file.slice(file.lastIndexOf('/') + 1); return languageOf(name) !== null || TEXT.test(name) || NAMES.test(name); };
