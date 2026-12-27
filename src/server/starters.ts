/** The first files of new projects and scripts: small, without anything to install, and they run at once. */
type Files = Record<string, string>;
/** A name that every language takes as the name of a package. */
const plain = (name: string) => name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';

export const PROJECTS: Record<string, (name: string) => Files> = {
  typescript: (name) => ({
    'package.json': `${JSON.stringify({ name: plain(name), version: '0.1.0', private: true, type: 'module', scripts: { start: 'node src/main.ts', dev: 'node --watch src/main.ts', test: 'node --test' } }, null, 2)}\n`,
    'tsconfig.json': `${JSON.stringify({ compilerOptions: { target: 'ES2024', module: 'NodeNext', strict: true, noEmit: true, allowImportingTsExtensions: true, erasableSyntaxOnly: true, verbatimModuleSyntax: true }, include: ['src', 'test'] }, null, 2)}\n`,
    '.gitignore': 'node_modules\ndist\n.env\n.DS_Store\n',
    'src/greet.ts': "export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n",
    'src/main.ts': "import { greet } from './greet.ts';\n\nconsole.log(greet('world'));\n",
    'test/greet.test.ts': "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { greet } from '../src/greet.ts';\n\ntest('greets by name', () => {\n  assert.equal(greet('Ada'), 'Hello, Ada!');\n});\n",
  }),
  go: (name) => ({
    'go.mod': `module ${plain(name)}\n\ngo 1.22\n`,
    '.gitignore': `/${plain(name)}\n.env\n.DS_Store\n`,
    'main.go': 'package main\n\nimport "fmt"\n\nfunc greet(name string) string {\n\treturn "Hello, " + name + "!"\n}\n\nfunc main() {\n\tfmt.Println(greet("world"))\n}\n',
    'main_test.go': 'package main\n\nimport "testing"\n\nfunc TestGreet(t *testing.T) {\n\tif got := greet("Ada"); got != "Hello, Ada!" {\n\t\tt.Errorf("got %q", got)\n\t}\n}\n',
  }),
  python: () => ({
    '.gitignore': '__pycache__\n.venv\n.env\n.DS_Store\n',
    'main.py': 'def greet(name: str) -> str:\n    return f"Hello, {name}!"\n\n\nif __name__ == "__main__":\n    print(greet("world"))\n',
    'test_main.py': 'import unittest\n\nfrom main import greet\n\n\nclass GreetTest(unittest.TestCase):\n    def test_greets_by_name(self):\n        self.assertEqual(greet("Ada"), "Hello, Ada!")\n\n\nif __name__ == "__main__":\n    unittest.main()\n',
  }),
};
export const SCRIPTS: Record<string, string> = {
  typescript: "const name: string = 'world';\n\nconsole.log(`Hello, ${name}!`);\n",
  javascript: "const name = 'world';\n\nconsole.log(`Hello, ${name}!`);\n",
  go: 'package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("Hello, world!")\n}\n',
  python: 'name = "world"\n\nprint(f"Hello, {name}!")\n',
  shell: '#!/bin/bash\nset -euo pipefail\n\nname="world"\n\necho "Hello, $name!"\n',
  ruby: 'name = "world"\n\nputs "Hello, #{name}!"\n',
  swift: 'let name = "world"\n\nprint("Hello, \\(name)!")\n',
  java: 'class Main {\n    public static void main(String[] args) {\n        System.out.println("Hello, world!");\n    }\n}\n',
  php: '<?php\n\n$name = "world";\n\necho "Hello, $name!\\n";\n',
  lua: 'local name = "world"\n\nprint("Hello, " .. name .. "!")\n',
  perl: 'use strict;\nuse warnings;\n\nmy $name = "world";\n\nprint "Hello, $name!\\n";\n',
};
