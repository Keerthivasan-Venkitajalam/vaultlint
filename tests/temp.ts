// Throwaway projects for the tests.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { build } from 'esbuild';
import { main, type Io } from '../src/main';

const made: string[] = [];

/** Writes `files` into a new folder with a space in its name, and returns the folder. */
export function project(files: Record<string, string>): string {
  const root = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'vaultlint-'))), 'my project');
  made.push(dirname(root));
  mkdirSync(root);
  write(root, files);
  return root;
}

export function write(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

export function cleanUp(): void {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** Builds the command the way it is published, into its own folder, and returns the file. */
export async function bundle(name: string): Promise<string> {
  const outfile = resolve('tests', '.generated', name, 'cli.mjs');
  await build({
    entryPoints: ['src/cli.ts'],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    external: ['solc'],
    define: { __BUILD__: `"${name}"`, __VERSION__: '"0.0.0-test"' },
  });
  made.push(dirname(outfile));
  return outfile;
}

/** Runs the command line in this process. */
export async function vaultlint(cwd: string, args: string[], io: Partial<Io> = {}): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, { cwd, out: (t) => out.push(t), err: (t) => err.push(t), ...io });
  return { code, out: out.join(''), err: err.join('') };
}

export const TOKEN =
  'interface IToken { function balanceOf(address who) external view returns (uint256); function transfer(address to, uint256 amount) external returns (bool); }';

/** A vault with one finding, ERC20-UNCHECKED (medium), in `pay`. */
export const vault = (
  name = 'Vault',
  { imports = 'import {IToken} from "./IToken.sol";', pragma = '^0.8.20', extra = '' } = {},
) => `// SPDX-License-Identifier: MIT
pragma solidity ${pragma};

${imports}

contract ${name} {
    IToken public token;
    uint256 public held;

    function totalAssets() public view returns (uint256) {
        return held;
    }

    function pay(address to) external {
        token.transfer(to, 1);
    }
${extra}}
`;

export const token = `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n${TOKEN}\n`;
