/** Leafen's names for the languages web pages mark most, and the short names they use. */
const KNOWN = new Set(
  ('bash c c++ c# clojure css dart diff docker elixir erlang f# go graphql groovy haskell html java javascript json ' +
    'julia kotlin latex less lua makefile markdown matlab nix objective-c ocaml perl php powershell python r ruby ' +
    'rust sass scala scss shell sql swift toml typescript xml yaml').split(' '),
);
const SHORT: Record<string, string> = {
  cpp: 'c++', cs: 'c#', csharp: 'c#', dockerfile: 'docker', fsharp: 'f#', golang: 'go', js: 'javascript', jsx: 'javascript',
  kt: 'kotlin', md: 'markdown', objc: 'objective-c', pl: 'perl', ps1: 'powershell', py: 'python', python3: 'python', rb: 'ruby',
  rs: 'rust', sh: 'bash', tex: 'latex', ts: 'typescript', tsx: 'typescript', yml: 'yaml', zsh: 'shell',
};

export function languageOf(named = ''): string {
  const name = Object.hasOwn(SHORT, named) ? (SHORT[named] ?? '') : named;
  return KNOWN.has(name) ? name : 'plain text';
}
