import { collect, isEncrypted, offsetOf, referencedIds, rootDeclaration, text, typeOf, walk, type Node } from './ast';
import { lineOf, type CompileResult, type CompiledSource } from './compile-core';
import type { Fix } from './fixes';
import { linksFromSource, PRETEND } from './links';
import { isLock } from './order';
import { checkInvertedPrice, checkVault, trustedOnly, type Step } from './vaults';
import { alwaysReverts, basesOf, contractOf } from './tokens';
import { bound, calleeOf, calls, dispatch, expand, isPublic, params, refersTo, type Links, type Scope } from './scope';

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export interface Rule {
  id: string;
  severity: Severity;
  title: string;
  help: string;
}

export interface Finding {
  rule: string;
  severity: Severity;
  title: string;
  message: string;
  file: string;
  line: number;
  contract: string;
  function?: string;
  /** A suggested patch, where the repair is mechanical (see fixes.ts). */
  fix?: Fix;
  /** The contracts between the vault and the mistake, when it is in another one. */
  path?: Step[];
}

export const RULES: Rule[] = [
  {
    id: 'FHE-HANDLE-AUTH',
    severity: 'high',
    title: 'Encrypted handle accepted without an ACL check',
    help: 'A public function takes an encrypted handle (euint*/ebool/eaddress) from the caller and uses it without FHE.isSenderAllowed(handle). Any caller can pass a ciphertext that belongs to someone else. Take externalEuint* + proof and call FHE.fromExternal, or require FHE.isSenderAllowed(handle).',
  },
  {
    id: 'FHE-ALLOW-THIS',
    severity: 'medium',
    title: 'Encrypted state written without FHE.allowThis',
    help: 'A new ciphertext is stored in contract state but the contract is not granted access to it, so later transactions cannot compute on it. Call FHE.allowThis(value) after every encrypted state write.',
  },
  {
    id: 'FHE-ACL-GRANT',
    severity: 'high',
    title: "Caller can grant access to another holder's ciphertext",
    help: 'FHE.allow gives a caller-chosen account access to a ciphertext that does not belong to the caller (not keyed by msg.sender or by that same account), with no access control. That discloses balances. Only let holders share their own values, or restrict the function.',
  },
  {
    id: 'FHE-BALANCE-DISCLOSED',
    severity: 'high',
    title: 'Per-account confidential balance made publicly decryptable',
    help: "FHE.makePubliclyDecryptable marks a ciphertext as decryptable by anyone, permanently. Applied to a per-account balance held in a mapping, it discloses that holder's balance to the whole network - the confidentiality the vault exists to protect. Only make aggregates or values the protocol means to reveal publicly decryptable; to let a holder read their own balance, grant FHE.allow(value, holder) and have them decrypt it privately.",
  },
  {
    id: 'FHE-UNDERFLOW',
    severity: 'high',
    title: 'Encrypted subtraction without an underflow guard',
    help: 'FHE.sub wraps around silently instead of reverting. Compare first and select a safe amount: amount = FHE.select(FHE.le(x, balance), x, FHE.asEuint64(0)).',
  },
  {
    id: 'FHE-OVERFLOW',
    severity: 'medium',
    title: 'Caller-controlled encrypted addition stored without an overflow guard',
    help: 'FHE.add/FHE.mul wrap around silently. When an operand comes from the caller, guard the result: sum = FHE.add(a, b); a = FHE.select(FHE.ge(sum, a), sum, a).',
  },
  {
    id: 'FHE-DECRYPT-UNVERIFIED',
    severity: 'critical',
    title: 'Decryption result used without proof verification',
    help: 'A function decodes caller-supplied cleartexts without FHE.checkSignatures. Anyone can submit any value. Verify the KMS proof for the expected handles before using the cleartexts.',
  },
  {
    id: 'FHE-DECRYPT-HANDLES',
    severity: 'high',
    title: 'Decryption proof verified for caller-chosen handles',
    help: "FHE.checkSignatures is called with a handle list supplied by the caller, so a valid proof for an unrelated (e.g. the caller's own) ciphertext is accepted. Build the handle list from handles stored by the contract.",
  },
  {
    id: 'FHE-DECRYPT-REPLAY',
    severity: 'medium',
    title: 'Verified decryption can be applied more than once',
    help: 'Decryption proofs stay valid, and this function neither checks nor clears a pending-request flag. The same result can be submitted repeatedly. Track pending requests in state and clear them when consumed.',
  },
  {
    id: '4626-DONATION',
    severity: 'high',
    title: 'Share price follows the raw token balance',
    help: 'totalAssets() returns asset.balanceOf(address(this)), so a direct transfer to the vault changes the share price. Combined with an empty vault this enables the first-depositor inflation attack. Track deposited assets internally, or use virtual shares (_decimalsOffset) and seed the vault.',
  },
  {
    id: '4626-OFFSET',
    severity: 'medium',
    title: 'No virtual-share offset (inflation attack mitigation)',
    help: 'The vault inherits OpenZeppelin ERC4626 with the default _decimalsOffset() of 0. Override it (e.g. return 6) so an inflation attack costs the attacker far more than it can take from depositors.',
  },
  {
    id: '4626-AUTH',
    severity: 'critical',
    title: 'Anyone can withdraw for any owner',
    help: 'withdraw(assets, receiver, owner) and redeem(shares, receiver, owner) burn the shares of `owner` and pay `receiver`. EIP-4626 allows this only for the owner, or for a caller the owner approved. Overrides often lose the check: add `if (msg.sender != owner) _spendAllowance(owner, msg.sender, shares);`, or finish with super._withdraw(…), which does it.',
  },
  {
    id: '4626-UNPAID',
    severity: 'critical',
    title: 'Shares are minted without taking the assets',
    help: 'Every public way in (deposit and mint) has to collect the assets before it mints. When _deposit is overridden for one route, the inherited mint() or deposit() still reaches it. Pull the assets inside _deposit itself, or close the other route.',
  },
  {
    id: '4626-NAV',
    severity: 'high',
    title: 'Share price counts tokens anyone can send in, at a quoted price',
    help: "The vault values another token by its live balance and a quote (an oracle, an exchange rate, another vault's convertToAssets). Anyone can transfer that token in, or stake it on the vault's behalf, and the share price jumps at once. If the token can be bought for less than the quote says, that is a profit taken from the other depositors. Count only what the vault itself put there (keep the amount in storage), or cap how far the share price may move at a time.",
  },
  {
    id: '4626-UNBURNED',
    severity: 'critical',
    title: 'Pays out for shares it does not take',
    help: 'Every way out has to burn the shares it pays for, before it pays. Check emergency exits too: they are written last and tested least.',
  },
  {
    id: '4626-CALLDATA',
    severity: 'high',
    title: 'Runs a call the caller wrote',
    help: 'A public function that forwards bytes from its caller to another contract acts with the rights of the vault. Restrict who may call it, or build the call inside the contract from checked values (route, recipient, minimum amount).',
  },
  {
    id: '4626-SPOT',
    severity: 'high',
    title: "Share value read from a pool's current state",
    help: 'get_dy, calc_withdraw_one_coin, getReserves, slot0 and their like answer for this very moment, and a flash loan decides what that is. Value positions with an independent price and compare it with the pool, or use a time-weighted one.',
  },
  {
    id: '4626-LATE-BURN',
    severity: 'high',
    title: 'Counts the shares after the money is gone',
    help: 'Burn the shares before anything leaves the vault, and burn the number that was paid for. Reading the balance again after an Ether transfer, or after a call that makes one, lets the receiver move the shares away first. A reentrancy guard on withdraw() does not cover transfer().',
  },
  {
    id: '4626-SIGNED',
    severity: 'high',
    title: 'The signature leaves out part of what it allows',
    help: 'Hash every field the function acts on: the target, the tokens, the amounts and the receiver, not only the call data. abi.encode of the whole struct (or the EIP-712 hash of each nested struct) cannot forget one.',
  },
  {
    id: '4626-LATE-YIELD',
    severity: 'medium',
    title: 'New shares are paid for time before they existed',
    help: 'Bring the reward per share up to date first, then add the new shares. In the other order a deposit takes part in everything that built up since the last update, and can leave in the same transaction.',
  },
  {
    id: '4626-SLIPPAGE',
    severity: 'medium',
    title: 'Anyone can make it trade at any price',
    help: 'A harvest that everyone may call must not accept zero as the minimum. Derive the minimum from an independent price, or let only a keeper with a private route call it. When a user leaves, let them say the least they accept and pass it on, or check what came back.',
  },
  {
    id: '4626-INVERTED',
    severity: 'high',
    title: 'Inverted price can round down to zero',
    help: 'A constant divided by a price becomes zero as soon as the price passes that constant, and a zero exchange rate turns every solvency check into a pass. Require the result to be greater than zero, and bound the price before dividing.',
  },
  {
    id: '4626-ROUNDING',
    severity: 'medium',
    title: "ERC-4626 conversion rounds in the user's favour",
    help: 'EIP-4626 requires rounding against the user: previewMint/mint and previewWithdraw/withdraw round up; previewDeposit/deposit, previewRedeem/redeem and convertTo* round down.',
  },
  {
    id: 'ERC20-UNCHECKED',
    severity: 'medium',
    title: 'ERC-20 call return value ignored',
    help: 'Some tokens return false instead of reverting, and some (e.g. USDT) return nothing. Use SafeERC20 (safeTransfer, safeTransferFrom, forceApprove).',
  },
  {
    id: '7540-AUTH',
    severity: 'critical',
    title: 'ERC-7540 request or claim acts for an account without authorisation',
    help: "requestDeposit/requestRedeem take assets or shares from `owner`, and asynchronous claims (deposit/mint/withdraw/redeem with a `controller`) pay out a controller's claim. ERC-7540 requires msg.sender to be that account or an approved operator: require(owner == msg.sender || isOperator[owner][msg.sender]) (for redeem requests, an ERC-20 allowance via _spendAllowance also works). Without it, anyone can redeem or claim other users' positions.",
  },
  {
    id: '7540-PREVIEW',
    severity: 'medium',
    title: 'ERC-7540 asynchronous flow has a preview function that does not revert',
    help: 'For an asynchronous redeem (requestRedeem), previewRedeem and previewWithdraw MUST revert; for an asynchronous deposit (requestDeposit), previewDeposit and previewMint MUST revert. Integrators otherwise treat the preview as a synchronous quote.',
  },
  {
    id: '7984-SILENT',
    severity: 'critical',
    title: 'ERC-7984 transfer result ignored: accounting uses the requested amount',
    help: 'ERC-7984 confidential transfers do not revert when the sender lacks funds: they move zero and return the encrypted amount actually transferred. Crediting deposits with the requested amount lets anyone mint balances for free. Use the returned handle: euint64 sent = token.confidentialTransferFrom(from, address(this), amount); then credit `sent`.',
  },
  {
    id: '4626-ORACLE',
    severity: 'high',
    title: 'ERC-4626 exchange rate used as a price',
    help: "convertToAssets/previewRedeem/pricePerShare report the vault's live rate, which a direct donation to the vault (or a manipulated underlying) moves within one transaction. Pricing collateral with it enables inflation-based borrowing and liquidation attacks. Cap or rate-limit the rate (e.g. allow at most x% growth per update), use a time-weighted value, or price the underlying with an independent oracle.",
  },
  {
    id: 'REENTRANCY',
    severity: 'medium',
    title: 'State updated after sending value',
    help: 'A low-level call or Ether transfer happens before state is updated and the function has no nonReentrant guard. Update state first (checks-effects-interactions) or add ReentrancyGuard.',
  },
];

const RULE = Object.fromEntries(RULES.map((r) => [r.id, r]));
const CEIL = new Set(['Ceil', 'Expand']);
const FLOOR = new Set(['Floor', 'Trunc']);
const ROUND_UP_FNS = new Set(['previewMint', 'mint', 'previewWithdraw', 'withdraw']);
const ROUND_DOWN_FNS = new Set(['previewDeposit', 'deposit', 'previewRedeem', 'redeem', 'convertToShares', 'convertToAssets']);

interface Ctx {
  src: CompiledSource;
  contract: Node;
  fn: Node;
  /** The contract and what it inherits, most derived first. */
  bases: Node[];
  /** Which contract a call goes to, where the chain has been asked. */
  links?: Links;
  stateVars: Map<number, Node>;
  fheName: (call: Node) => string | undefined;
  /** The contract, or one it inherits from, works with fhEVM ciphertexts. */
  confidential: boolean;
  add: (rule: string, at: Node, message?: string) => void;
  /** The function body plus the modifiers and internal helpers that run with it. */
  scopes: Scope[];
  /** Source text of any node, whichever file it is in. */
  nodeText: (n: Node) => string;
  byId: Map<number, Node>;
}

/** Operands of an FHE library call, written `FHE.add(a, b)` or, with `using FHE for …`, `a.add(b)`. */
function operands(call: Node): Node[] {
  const receiver = call.expression?.expression as Node | undefined;
  const args = (call.arguments ?? []) as Node[];
  return receiver && !typeOf(receiver).startsWith('type(library') ? [receiver, ...args] : args;
}

export interface AuditOptions {
  /** Contracts to leave out by name: library code inside a flattened file. */
  skip?: (contract: string) => boolean;
  /** The contract that was deployed, when that is known. Rules about a whole vault then leave out its older bases. */
  main?: string;
  /** Where calls to other contracts go, as read from the chain (see follow.ts). */
  links?: Links;
  /** Where the contract is deployed. */
  self?: string;
}

/** Runs every detector over the contracts defined in `targetFiles`. */
export function audit(result: CompileResult, targetFiles: string[], options: AuditOptions = {}): Finding[] {
  const findings: Finding[] = [];
  const byId = new Map<number, Node>();
  for (const s of Object.values(result.sources)) walk(s.ast, (n) => byId.set(n.id, n));
  // Source text by solc file index, so helpers in other files read correctly.
  const contentByIndex = new Map<string, string>();
  for (const s of Object.values(result.sources)) contentByIndex.set(String(s.ast.src).split(':')[2], s.content);
  const nodeText = (n: Node) => {
    const [start, len, file] = n.src.split(':');
    return (contentByIndex.get(file) ?? '').slice(Number(start), Number(start) + Number(len));
  };

  // Functions of the fhEVM FHE library, so calls are recognised however they are written.
  const fheFns = new Map<number, string>();
  for (const s of Object.values(result.sources)) {
    for (const lib of collect(s.ast, (n) => n.nodeType === 'ContractDefinition' && n.name === 'FHE' && n.contractKind === 'library')) {
      for (const f of lib.nodes) if (f.nodeType === 'FunctionDefinition') fheFns.set(f.id, f.name);
    }
  }
  const fheName = (call: Node) => {
    if (call.nodeType !== 'FunctionCall') return undefined;
    const callee = call.expression;
    const ref = callee?.referencedDeclaration;
    if (typeof ref !== 'number') return undefined;
    // compileSources leaves out the trees of fhEVM's own library. A member that is declared in
    // none of the trees we have is therefore one of its functions, as `FHE.add(a, b)` or `a.add(b)`.
    // (Negative ids are the language's built-ins.)
    if (ref > 0 && !byId.has(ref) && callee.nodeType === 'MemberAccess') return callee.memberName as string;
    return fheFns.get(ref);
  };

  for (const file of targetFiles) {
    const src = result.sources[file];
    if (!src) continue;
    for (const contract of collect(src.ast, (n) => n.nodeType === 'ContractDefinition' && n.contractKind === 'contract' && !options.skip?.(n.name))) {
      const bases = (contract.linearizedBaseContracts as number[]).map((id) => byId.get(id)).filter(Boolean) as Node[];
      const stateVars = new Map<number, Node>();
      for (const b of bases) for (const v of b.nodes) if (v.nodeType === 'VariableDeclaration' && v.stateVariable) stateVars.set(v.id, v);

      const confidential = bases.some((b) => calls(b).some((c) => fheName(c)));

      const report = (rule: string, at: Node, fn?: Node, message?: string) =>
        findings.push({
          rule,
          severity: RULE[rule].severity,
          title: RULE[rule].title,
          message: message ?? RULE[rule].title,
          file,
          line: lineOf(src, at.src),
          contract: contract.name,
          function: fn?.name || fn?.kind,
        });

      checkAsyncPreview(contract, bases, report, nodeText);

      for (const fn of contract.nodes as Node[]) {
        if (fn.nodeType !== 'FunctionDefinition' || !fn.body) continue;
        const scopes = expand(fn, byId, nodeText, bases);
        const ctx: Ctx = {
          src,
          contract,
          fn,
          bases,
          links: options.links,
          stateVars,
          fheName,
          confidential,
          scopes,
          nodeText,
          byId,
          add: (rule, at, message) => report(rule, at, fn, message),
        };
        checkHandleAuth(ctx);
        checkAllowThis(ctx);
        checkAclGrant(ctx);
        checkPublicDisclosure(ctx);
        checkArithmetic(ctx);
        checkDecryption(ctx);
        checkRounding(ctx);
        checkErc20(ctx);
        checkReentrancy(ctx, byId);
        checkAsyncAuth(ctx);
        check7984(ctx);
        checkRateOracle(ctx);
        checkInvertedPrice(fn, byId, nodeText, ctx.add);
      }
    }
  }

  // Rules about a whole vault look at what can be deployed: contracts that are not abstract, or that nothing else inherits.
  const isTarget = new Set(targetFiles);
  const pathByIndex = new Map(Object.values(result.sources).map((s) => [String(s.ast.src).split(':')[2], s]));
  const sourceOf = (n: Node) => pathByIndex.get(n.src.split(':')[2]);
  const candidates = targetFiles.flatMap((f) =>
    result.sources[f]
      ? collect(result.sources[f].ast, (n) => n.nodeType === 'ContractDefinition' && n.contractKind === 'contract' && !options.skip?.(n.name))
      : [],
  );
  const own = (n: Node) => {
    const s = sourceOf(n);
    const holder = byId.get(n.scope);
    return !!s && isTarget.has(s.path) && !(holder?.nodeType === 'ContractDefinition' && options.skip?.(holder.name));
  };
  const written = linksFromSource(byId, (n) => isTarget.has(sourceOf(n)?.path ?? '') && !options.skip?.(n.name));
  // What the chain says goes first. Where it only gives an address without a source, the source at hand may still say whose it is.
  const links: Links = (c) => {
    const read = options.links?.(c) ?? [];
    return read.some((t) => t.fn) ? read : written(c);
  };
  const inherited = new Set(candidates.flatMap((c) => (c.linearizedBaseContracts as number[]).slice(1)));
  const reported = new Set<string>();
  for (const contract of candidates.filter((c) => !inherited.has(c.id) || (options.main ? c.name === options.main : !c.abstract))) {
    const bases = (contract.linearizedBaseContracts as number[]).map((id) => byId.get(id)).filter(Boolean) as Node[];
    checkVault({
      contract,
      bases,
      byId,
      nodeText,
      own,
      links,
      self: options.self,
      where: (n) => {
        const s = sourceOf(n)!;
        const line = lineOf(s, n.src);
        return { file: s.path, line, code: s.content.split('\n')[line - 1].trim() };
      },
      report: (rule, at, fn, message, severity, path) => {
        const s = sourceOf(at)!;
        const key = `${rule}|${at.src}`;
        if (reported.has(key)) return;
        reported.add(key);
        const holder = fn && byId.get(fn.scope);
        // Seen by the look at a single function too: what the whole vault shows says more.
        const known = findings.findIndex((f) => f.rule === rule && f.file === s.path && f.line === lineOf(s, at.src));
        if (known >= 0) findings.splice(known, 1);
        findings.push({
          rule,
          severity: severity ?? RULE[rule].severity,
          title: RULE[rule].title,
          message: message ?? RULE[rule].title,
          file: s.path,
          line: lineOf(s, at.src),
          contract: holder?.name ?? contract.name,
          function: fn?.name || fn?.kind,
          ...(path && { path }),
        });
      },
    });
  }
  const order: Severity[] = ['critical', 'high', 'medium', 'low'];
  // `// vaultlint-ignore 4626-NAV: only the vault can hold this token`, on the line or the one above it.
  const ignored = (f: Finding) => {
    const lines = result.sources[f.file].content.split('\n');
    return [lines[f.line - 1], lines[f.line - 2]].some((l) => {
      const m = /\/\/\s*vaultlint-ignore\s+([\w-]+(?:\s*,\s*[\w-]+)*)\s*:\s*\S/.exec(l ?? '');
      return !!m && m[1].split(/\s*,\s*/).includes(f.rule);
    });
  };
  return findings
    .filter((f) => !ignored(f))
    .sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || a.file.localeCompare(b.file) || a.line - b.line);
}

function checkHandleAuth(ctx: Ctx) {
  const { fn, fheName, scopes, add } = ctx;
  if (!isPublic(fn)) return;
  const encrypted = params(fn).filter((p) => isEncrypted(typeOf(p)));
  // A handle that a contract of our own choosing hands over is as good as that contract.
  if (!encrypted.length || trustedOnly(ctx, scopes)) return;
  const verified = calls(fn.body)
    .filter((c) => fheName(c) === 'checkSignatures')
    .map((c) => operands(c)[0]);
  /** Naming a handle in an event, or proving what is in it, needs no permission: the proof only exists once it may be known. */
  const harmless = (parents: Node[]) =>
    parents.some((n, i) => {
      if (n.nodeType === 'EmitStatement' || n.nodeType === 'RevertStatement') return true;
      if (n.nodeType === 'FunctionCall' && fheName(n) === 'isInitialized') return true;
      if (n.nodeType !== 'FunctionCall' || n.expression?.memberName !== 'unwrap') return false;
      const into = parents.slice(0, i).findLast((x) => x.nodeType === 'Assignment' || x.nodeType === 'VariableDeclarationStatement');
      const name = into?.nodeType === 'Assignment' ? rootDeclaration(into.leftHandSide) : into?.declarations?.[0]?.id;
      return verified.some((v) => v && (parents.slice(0, i).includes(v) || (name !== undefined && referencedIds(v).has(name))));
    });
  for (const p of encrypted) {
    let used = false;
    walk(fn.body, (n, parents) => {
      if (n.nodeType === 'Identifier' && n.referencedDeclaration === p.id && !harmless(parents)) used = true;
    });
    if (!used) continue;
    const checked = scopes.some((s) =>
      calls(s.body).some((c) => {
        const name = fheName(c);
        const ref = operands(c)[0]?.referencedDeclaration;
        return (name === 'isSenderAllowed' || name === 'isAllowed') && typeof ref === 'number' && refersTo(scopes, ref, p.id);
      }),
    );
    if (!checked) add('FHE-HANDLE-AUTH', p, `Parameter "${p.name}" (${typeOf(p)}) is used without FHE.isSenderAllowed(${p.name}).`);
  }
}

function checkAllowThis({ src, fn, stateVars, fheName, scopes, nodeText, add }: Ctx) {
  const toThis = (c: Node) => {
    const name = fheName(c);
    return name === 'allowThis' || (name === 'allow' && /^address\(this\)$/.test(nodeText(operands(c)[1] ?? c)));
  };
  const allowed = new Set<string>();
  for (const s of scopes) for (const c of calls(s.body)) if (toThis(c) && operands(c)[0]) allowed.add(bound(s, nodeText(operands(c)[0])));
  /** Whether the vault can use what is stored. Grants hand the ciphertext on: `x.add(y).allowThis().allow(from)`. */
  const kept = (e: Node, depth = 0): boolean => {
    if (allowed.has(text(src.content, e))) return true;
    if (e.nodeType === 'TupleExpression' && e.components?.length === 1) return kept(e.components[0], depth);
    if (e.nodeType === 'Conditional') return kept(e.trueExpression, depth) && kept(e.falseExpression, depth);
    if (e.nodeType === 'FunctionCall') {
      if (toThis(e)) return true;
      if (/^(allow|allowTransient|makePubliclyDecryptable)$/.test(fheName(e) ?? '')) return kept(operands(e)[0], depth);
      // euint64.wrap(0) is no ciphertext, only an empty place.
      return e.expression?.memberName === 'wrap' && /^type\(e/.test(typeOf(e.expression.expression)) && /^(0|bytes32\(0\))$/.test(nodeText(e.arguments[0]));
    }
    if (e.nodeType !== 'Identifier' || depth > 3 || stateVars.has(e.referencedDeclaration)) return false;
    // A local: every value it is given has to be usable.
    const given = collect(
      fn.body,
      (n) =>
        (n.nodeType === 'VariableDeclarationStatement' &&
          n.declarations?.length === 1 &&
          n.declarations[0]?.id === e.referencedDeclaration &&
          !!n.initialValue) ||
        (n.nodeType === 'Assignment' && rootDeclaration(n.leftHandSide) === e.referencedDeclaration),
    ).map((n) => (n.nodeType === 'Assignment' ? n.rightHandSide : n.initialValue) as Node);
    return given.length > 0 && given.every((v) => kept(v, depth + 1));
  };
  for (const a of collect(fn.body, (n) => n.nodeType === 'Assignment')) {
    const root = rootDeclaration(a.leftHandSide);
    if (root === undefined || !stateVars.has(root) || !isEncrypted(typeOf(a.leftHandSide))) continue;
    const lhs = text(src.content, a.leftHandSide);
    if (!allowed.has(lhs) && !kept(a.rightHandSide)) add('FHE-ALLOW-THIS', a, `"${lhs}" is assigned a new ciphertext without FHE.allowThis(${lhs}).`);
  }
}

function checkAclGrant({ src, fn, stateVars, fheName, add }: Ctx) {
  if (!isPublic(fn) || (fn.modifiers ?? []).length) return;
  const paramIds = new Set(params(fn).map((p) => p.id));
  for (const c of calls(fn.body)) {
    const [value, account] = operands(c);
    if (fheName(c) !== 'allow' || !account) continue;
    const accountRefs = referencedIds(account);
    if (![...accountRefs].some((id) => paramIds.has(id))) continue;
    const root = rootDeclaration(value);
    if (root === undefined || !stateVars.has(root)) continue;
    const valueText = text(src.content, value);
    const ownedByCaller = valueText.includes('msg.sender');
    const ownedByGrantee = [...referencedIds(value)].some((id) => accountRefs.has(id) && id !== root);
    if (!ownedByCaller && !ownedByGrantee)
      add('FHE-ACL-GRANT', c, `FHE.allow(${valueText}, ${text(src.content, account)}) lets the caller choose who can read another holder's ciphertext.`);
  }
}

/** True if an lvalue reaches its root variable through at least one index: a per-key value such as `_shares[holder]`. */
function isIndexed(n: Node | undefined): boolean {
  while (n) {
    if (n.nodeType === 'IndexAccess') return true;
    if (n.nodeType === 'MemberAccess') n = n.expression;
    else return false;
  }
  return false;
}

/**
 * A per-account confidential balance made publicly decryptable. FHE.makePubliclyDecryptable on a
 * value the whole protocol may reveal (an aggregate, a settled withdrawal amount) is fine; on a
 * holder's balance kept in a mapping it discloses that holder's balance to everyone, irreversibly.
 */
function checkPublicDisclosure({ src, fn, stateVars, fheName, add }: Ctx) {
  for (const c of calls(fn.body)) {
    if (fheName(c) !== 'makePubliclyDecryptable') continue;
    const value = operands(c)[0];
    if (!value || !isEncrypted(typeOf(value)) || !isIndexed(value)) continue;
    const root = rootDeclaration(value);
    if (root !== undefined && stateVars.has(root))
      add('FHE-BALANCE-DISCLOSED', c, `FHE.makePubliclyDecryptable(${text(src.content, value)}) exposes a holder's confidential balance to everyone.`);
  }
}

function checkArithmetic({ src, fn, stateVars, fheName, add }: Ctx) {
  // Provenance of operands: locals assigned from FHE.select, and caller-supplied
  // ciphertexts (encrypted parameters and FHE.fromExternal results). An address
  // parameter that merely indexes a mapping is not caller-controlled arithmetic.
  const fromSelect = new Set<number>();
  const fromCaller = new Set<number>(
    params(fn)
      .filter((p) => isEncrypted(typeOf(p)))
      .map((p) => p.id),
  );
  for (const d of collect(fn.body, (n) => n.nodeType === 'VariableDeclarationStatement')) {
    const init = d.initialValue as Node | undefined;
    const name = init && fheName(init);
    for (const decl of d.declarations ?? []) {
      if (!decl) continue;
      if (name === 'select') fromSelect.add(decl.id);
      if (name === 'fromExternal') fromCaller.add(decl.id);
    }
  }
  const compared = calls(fn.body)
    .filter((c) => ['le', 'lt', 'ge', 'gt'].includes(fheName(c) ?? ''))
    .flatMap((c) => operands(c).map((a) => text(src.content, a)));

  for (const a of collect(fn.body, (n) => n.nodeType === 'Assignment')) {
    const root = rootDeclaration(a.leftHandSide);
    if (root === undefined || !stateVars.has(root)) continue;
    const rhs = a.rightHandSide as Node;
    const op = fheName(rhs);
    if (!op) continue;
    const [x, y] = operands(rhs);
    if (!y) continue;
    const yIds = referencedIds(y);
    if (op === 'sub') {
      const guarded = [...yIds].some((id) => fromSelect.has(id)) || compared.includes(text(src.content, y));
      if (!guarded) add('FHE-UNDERFLOW', rhs, `FHE.sub(${text(src.content, x)}, ${text(src.content, y)}) can wrap around below zero.`);
    } else if (op === 'add' || op === 'mul') {
      const callerControlled = [x, y].some((arg) => arg?.nodeType === 'Identifier' && fromCaller.has(arg.referencedDeclaration));
      if (callerControlled)
        add('FHE-OVERFLOW', rhs, `FHE.${op} with a caller-controlled operand is stored in "${text(src.content, a.leftHandSide)}" without an overflow guard.`);
    }
  }
}

/** Words that go with the results of a decryption, in the name of the function or of what it is given. */
const RESULTS = /clear|plain|decrypt|reveal|disclos|result|callback|fulfil|finali[sz]e|settle/i;

const isView = (d: Node | undefined) => ['view', 'pure'].includes(d?.stateMutability);

function checkDecryption({ src, fn, stateVars, fheName, scopes, confidential, byId, add }: Ctx) {
  const bytesParams = params(fn).filter((p) => /^bytes( calldata| memory)?$/.test(typeOf(p)));
  const bytesIds = new Set(bytesParams.map((p) => p.id));
  const verifies = calls(fn.body).filter((c) => fheName(c) === 'checkSignatures');
  const decodes = calls(fn.body).filter(
    (c) =>
      c.expression?.nodeType === 'MemberAccess' &&
      c.expression.memberName === 'decode' &&
      text(src.content, c.expression.expression) === 'abi' &&
      c.arguments[0]?.nodeType === 'Identifier' &&
      bytesIds.has(c.arguments[0].referencedDeclaration),
  );
  // Any contract may decode bytes: settings for a module, or new encrypted inputs, which fromExternal checks.
  // The results of a decryption say so, or come with the request, the handles or the proof they belong to.
  const inputs = params(fn).some((p) => /^externalE/.test(typeOf(p)));
  const results = decodes.filter(
    (c) =>
      !/\bexternalE/.test(text(src.content, c.arguments[1] ?? c)) &&
      (RESULTS.test(`${fn.name} ${c.arguments[0].name}`) ||
        params(fn).some((p) => /signature|handle|request_?id/i.test(p.name) || (/proof/i.test(p.name) && !inputs))),
  );
  if (results.length && !verifies.length && fn.kind !== 'constructor' && confidential)
    add('FHE-DECRYPT-UNVERIFIED', results[0], `Cleartexts in "${text(src.content, results[0].arguments[0])}" are decoded without FHE.checkSignatures.`);

  const paramIds = new Set(params(fn).map((p) => p.id));
  for (const v of verifies) {
    const handles = operands(v)[0];
    if (handles && [...referencedIds(handles)].some((id) => paramIds.has(id)))
      add('FHE-DECRYPT-HANDLES', v, `FHE.checkSignatures verifies "${text(src.content, handles)}", which the caller supplies.`);
  }
  if (verifies.length) {
    // Replay protection = the function reads or clears a pending flag in state.
    const statefulGuard = scopes.some(
      (s) =>
        collect(s.body, (n) => n.nodeType === 'UnaryOperation' && n.operator === 'delete' && stateVars.has(rootDeclaration(n.subExpression) ?? -1)).length >
          0 ||
        collect(s.body, (n) => n.nodeType === 'Assignment' && stateVars.has(rootDeclaration(n.leftHandSide) ?? -1) && typeOf(n.leftHandSide) === 'bool')
          .length > 0,
    );
    // Saying the same thing twice in an event changes nothing.
    const library = (s: Scope): boolean => !!s.from && (!!fheName(s.from.call) || library(s.from.scope));
    const matters = scopes
      .filter((s) => !library(s))
      .some(
        (s) =>
          collect(s.body, (n) => {
            const to = n.nodeType === 'Assignment' ? rootDeclaration(n.leftHandSide) : undefined;
            return to !== undefined && (stateVars.has(to) || byId.get(to)?.storageLocation === 'storage');
          }).length > 0 ||
          calls(s.body).some((c) => /^(contract |address)/.test(typeOf(calleeOf(c)?.expression)) && !isView(byId.get(calleeOf(c)?.referencedDeclaration))),
      );
    if (!statefulGuard && matters)
      add('FHE-DECRYPT-REPLAY', verifies[0], 'The verified result is applied without consuming a pending request, so it can be replayed.');
  }
}

function checkRounding({ src, fn, add }: Ctx) {
  const expectUp = ROUND_UP_FNS.has(fn.name);
  const expectDown = ROUND_DOWN_FNS.has(fn.name);
  if (!expectUp && !expectDown) return;
  // Only the amount the function answers with is bound by the standard; vaults round other bookkeeping as they need to.
  const answers = new Set<number>((fn.returnParameters?.parameters ?? []).map((p: Node) => p.id));
  for (const r of collect(fn.body, (n) => n.nodeType === 'Return')) for (const id of referencedIds(r.expression ?? r)) answers.add(id);
  walk(fn.body, (m, parents) => {
    if (m.nodeType !== 'MemberAccess' || !typeOf(m).startsWith('enum Math.Rounding')) return;
    const mode = m.memberName as string;
    if (!((expectUp && FLOOR.has(mode)) || (expectDown && CEIL.has(mode)))) return;
    const into = parents.findLast((n) => ['Return', 'Assignment', 'VariableDeclarationStatement'].includes(n.nodeType));
    const answer =
      into?.nodeType === 'Return' ||
      (into?.nodeType === 'Assignment' && answers.has(rootDeclaration(into.leftHandSide) ?? -1)) ||
      (into?.nodeType === 'VariableDeclarationStatement' && (into.declarations ?? []).some((d: Node | null) => d && answers.has(d.id)));
    if (answer) add('4626-ROUNDING', m, `${fn.name} uses ${text(src.content, m)}; EIP-4626 requires rounding ${expectUp ? 'up' : 'down'} here.`);
  });
}

function checkErc20({ src, fn, bases, byId, add }: Ctx) {
  walk(fn.body, (n, parents) => {
    if (n.nodeType !== 'FunctionCall' || n.expression?.nodeType !== 'MemberAccess') return;
    const member = n.expression.memberName;
    if (!['transfer', 'transferFrom', 'approve'].includes(member)) return;
    const token = n.expression.expression as Node;
    if (!typeOf(token).startsWith('contract ')) return;
    if (parents[parents.length - 1]?.nodeType !== 'ExpressionStatement') return;
    // An NFT answers nothing and reverts. An ERC-20 whose interface forgot the answer still gives one.
    const type = contractOf(token, byId);
    const silent = byId.get(n.expression.referencedDeclaration)?.returnParameters?.parameters?.length === 0;
    const isErc20 = !!type && basesOf(type, byId).some((b) => (b.nodes as Node[]).some((f) => f.name === 'allowance'));
    if ((silent && !isErc20) || alwaysReverts(token, bases, byId)) return;
    add('ERC20-UNCHECKED', n, `Return value of ${text(src.content, n.expression)}(…) is ignored.`);
  });
}

function checkReentrancy({ fn, stateVars, add }: Ctx, byId: Map<number, Node>) {
  if (!isPublic(fn) || ['view', 'pure'].includes(fn.stateMutability)) return;
  if (
    (fn.modifiers ?? []).some(
      (m: Node) => /nonReentrant/i.test(m.modifierName?.name ?? '') || isLock(byId.get(m.modifierName?.referencedDeclaration), stateVars),
    )
  )
    return;
  const sends = calls(fn.body).filter((c) => {
    const e = c.expression?.nodeType === 'FunctionCallOptions' ? c.expression.expression : c.expression;
    return e?.nodeType === 'MemberAccess' && ['call', 'send', 'transfer'].includes(e.memberName) && typeOf(e.expression).startsWith('address');
  });
  if (!sends.length) return;
  const first = Math.min(...sends.map(offsetOf));
  const writesAfter = collect(
    fn.body,
    (n) =>
      (n.nodeType === 'Assignment' && stateVars.has(rootDeclaration(n.leftHandSide) ?? -1)) ||
      (n.nodeType === 'UnaryOperation' && n.operator === 'delete' && stateVars.has(rootDeclaration(n.subExpression) ?? -1)),
  ).filter((n) => offsetOf(n) > first);
  if (writesAfter.length) add('REENTRANCY', sends[0], 'Value is sent before state is updated, and the function has no reentrancy guard.');
}

// ---------- ERC-7540 asynchronous vaults ----------

/** Which parameter a request or claim acts for. Claims count only when they take a `controller` (the async signatures). */
const ASYNC_AUTH: Record<string, string> = {
  requestRedeem: 'owner',
  requestDeposit: 'owner',
  deposit: 'controller',
  mint: 'controller',
  withdraw: 'controller',
  redeem: 'controller',
};

function checkAsyncAuth(ctx: Ctx) {
  const { fn, scopes, nodeText, add } = ctx;
  const pname = ASYNC_AUTH[fn.name];
  if (!pname || !isPublic(fn)) return;
  const p = params(fn).find((x) => x.name === pname && typeOf(x) === 'address');
  if (!p) return;
  // The inner half of a vault, which only the vault itself may call, leaves the question to that vault.
  if (trustedOnly(ctx, scopes)) return;
  const refersP = (n: Node | undefined) => !!n && [...referencedIds(n)].some((id) => refersTo(scopes, id, p.id));
  const isSender = (n: Node | undefined) => !!n && /\bmsg\.sender\b|_msgSender\(\)/.test(nodeText(n));
  const guarded = scopes.some(
    (s) =>
      collect(
        s.body,
        (n) =>
          // owner == msg.sender (either order, == or !=)
          (n.nodeType === 'BinaryOperation' &&
            ['==', '!='].includes(n.operator) &&
            ((refersP(n.leftExpression) && isSender(n.rightExpression)) || (refersP(n.rightExpression) && isSender(n.leftExpression)))) ||
          // isOperator[owner][msg.sender]
          (n.nodeType === 'IndexAccess' && refersP(n) && isSender(n)) ||
          // _spendAllowance(owner, msg.sender, shares): ERC-20 approval, allowed for redeem requests
          (n.nodeType === 'FunctionCall' &&
            /^_?spendAllowance$/.test(n.expression?.name ?? n.expression?.memberName ?? '') &&
            refersP(n.arguments?.[0]) &&
            isSender(n.arguments?.[1])),
      ).length > 0,
  );
  if (!guarded)
    add(
      '7540-AUTH',
      p,
      `${fn.name} acts for "${pname}" without checking that msg.sender is ${pname} or an approved operator (isOperator[${pname}][msg.sender]).`,
    );
}

function checkAsyncPreview(
  contract: Node,
  bases: Node[],
  report: (rule: string, at: Node, fn?: Node, message?: string) => void,
  nodeText: (n: Node) => string,
) {
  // Linearised bases are most-derived first, so the first match is the implementation in effect.
  const fns = bases.flatMap((b) => (b.nodes as Node[]).filter((n) => n.nodeType === 'FunctionDefinition' && n.body));
  const find = (name: string) => fns.find((f) => f.name === name);
  const must = [...(find('requestRedeem') ? ['previewRedeem', 'previewWithdraw'] : []), ...(find('requestDeposit') ? ['previewDeposit', 'previewMint'] : [])];
  const fileOf = (n: Node) => n.src.split(':')[2];
  for (const name of must) {
    const f = find(name);
    if (!f) continue;
    const reverts =
      collect(
        f.body,
        (n) =>
          n.nodeType === 'RevertStatement' ||
          (n.nodeType === 'FunctionCall' && n.expression?.name === 'revert') ||
          (n.nodeType === 'FunctionCall' && n.expression?.name === 'require' && nodeText(n.arguments?.[0] ?? n) === 'false'),
      ).length > 0;
    if (reverts) continue;
    const local = fileOf(f) === fileOf(contract);
    report(
      '7540-PREVIEW',
      local ? f : contract,
      local ? f : undefined,
      `${contract.name} handles ${name.startsWith('previewRedeem') || name === 'previewWithdraw' ? 'redemptions' : 'deposits'} asynchronously but ${name}() returns a quote instead of reverting.`,
    );
  }
}

// ---------- ERC-7984 confidential tokens ----------

const PULL_7984 = new Set(['confidentialTransferFrom', 'confidentialTransferFromAndCall']);

/**
 * A vault pulls confidential tokens with confidentialTransferFrom(from, address(this), amount)
 * and must account with the returned handle: the requested amount is credited even when the
 * transfer silently moved nothing.
 */
function check7984({ fn, stateVars, nodeText, add }: Ctx) {
  walk(fn.body, (c, parents) => {
    if (c.nodeType !== 'FunctionCall' || c.expression?.nodeType !== 'MemberAccess' || !PULL_7984.has(c.expression.memberName)) return;
    if (!typeOf(c.expression.expression).startsWith('contract ')) return;
    const [, to, amount] = (c.arguments ?? []) as Node[];
    if (!to || !amount || !/^address\(this\)$/.test(nodeText(to))) return;
    const parent = parents[parents.length - 1];
    const call = `${nodeText(c.expression)}(…)`;
    if (parent?.nodeType === 'ExpressionStatement') {
      add('7984-SILENT', c, `The amount ${call} actually transferred is discarded; if the sender lacks funds it moves zero but the deposit is still credited.`);
      return;
    }
    // Returned into a local: flag state writes that use the requested amount and not the result.
    const result = parent?.nodeType === 'VariableDeclarationStatement' ? parent.declarations?.[0]?.id : undefined;
    if (result === undefined) return;
    const requested = referencedIds(amount);
    for (const a of collect(fn.body, (n) => n.nodeType === 'Assignment' && offsetOf(n) > offsetOf(c))) {
      if (!stateVars.has(rootDeclaration(a.leftHandSide) ?? -1) || !isEncrypted(typeOf(a.leftHandSide))) continue;
      const used = referencedIds(a.rightHandSide);
      if ([...requested].some((id) => used.has(id)) && !used.has(result))
        add('7984-SILENT', a, `"${nodeText(a.leftHandSide)}" is credited with the requested "${nodeText(amount)}" instead of what ${call} returned.`);
    }
  });
}

// ---------- ERC-4626 exchange rate as an oracle ----------

const RATE_FNS = /^(convertTo[A-Z]\w*|convert[A-Z][A-Z]\w*|previewRedeem|pricePerShare|getPricePerFullShare|getRate|exchangeRate)$/;
const PRICING = /price|valu|collateral|health|oracle|ltv|borrow|liquidat|answer|rate|feed|rounddata/i;

/**
 * A live ERC-4626 rate read from another contract in a pricing context, and not bounded by a
 * comparison or min/max in the same function.
 */
/** True when a rate comes out of a contract's own variables alone, so that tokens sent to it do not move the rate. */
function fromBooks(fn: Node, bases: Node[], byId: Map<number, Node>, nodeText: (n: Node) => string): boolean {
  const scopes = expand(fn, byId, nodeText, bases);
  const asks = (n: Node) =>
    calls(n).some((c) => {
      const callee = calleeOf(c);
      if (callee?.nodeType !== 'MemberAccess' || callee.memberName === 'decimals') return false;
      return /^contract /.test(typeOf(callee.expression)) || /^(call|staticcall|delegatecall)$/.test(callee.memberName);
    }) || collect(n, (x) => x.nodeType === 'MemberAccess' && x.memberName === 'balance' && /^address/.test(typeOf(x.expression))).length > 0;
  if (scopes.some((s) => asks(s.body))) return false;
  const vars = new Set(
    bases.flatMap((b) => (b.nodes as Node[]).filter((v) => v.nodeType === 'VariableDeclaration' && v.stateVariable && !v.constant)).map((v) => v.id),
  );
  const used = new Set(scopes.flatMap((s) => [...referencedIds(s.body)]).filter((id) => vars.has(id)));
  // A sync() that sets the variable to the balance brings the donation back in.
  const synced = bases
    .flatMap((b) => collect(b, (n) => n.nodeType === 'Assignment' && used.has(rootDeclaration(n.leftHandSide) ?? -1)))
    .some((a) => /\bbalanceOf\(\s*address\(this\)\s*\)|address\(this\)\.balance/.test(nodeText(a.rightHandSide)));
  return used.size > 0 && !synced;
}

/**
 * True when it is known which contract is asked for its rate, and that contract keeps its own books. From the
 * source alone that takes a type of the project's own: anything can stand behind a plain IERC4626.
 */
function keepsBooks(c: Node, byId: Map<number, Node>, nodeText: (n: Node) => string, links?: Links): boolean {
  const asked = byId.get(calleeOf(c)?.referencedDeclaration);
  const read = (links?.(c) ?? []).filter((t) => t.fn);
  if (read.length) return read.every((t) => fromBooks(t.fn!, t.bases, byId, nodeText));
  const type = contractOf(calleeOf(c)?.expression, byId);
  if (!type || !asked || /^I?ERC(4626|20|7540|7575)/.test(type.name)) return false;
  const all = [...byId.values()].filter(
    (n) =>
      n.nodeType === 'ContractDefinition' &&
      n.contractKind === 'contract' &&
      !n.abstract &&
      !PRETEND.test(n.name) &&
      (n.linearizedBaseContracts as number[]).includes(type.id),
  );
  const answers = all.map((k) => ({ bases: basesOf(k, byId), fn: dispatch(basesOf(k, byId), asked) }));
  return answers.length > 0 && answers.every((a) => a.fn.body && fromBooks(a.fn, a.bases, byId, nodeText));
}

function checkRateOracle({ fn, contract, nodeText, byId, links, add }: Ctx) {
  // A constructor seeding the rate once at deployment is not a live price feed.
  if (fn.kind === 'constructor' || (!PRICING.test(fn.name ?? '') && !PRICING.test(contract.name))) return;
  const bounded = (ids: Set<number>, call: Node) =>
    collect(fn.body, (n) => n.nodeType === 'BinaryOperation' && ['<', '<=', '>', '>='].includes(n.operator)).some(
      (b) => [...referencedIds(b)].some((id) => ids.has(id)) || collect(b, (x) => x === call).length > 0,
    ) ||
    collect(fn.body, (n) => n.nodeType === 'FunctionCall' && /^(min|max|clamp|bound)$/i.test(n.expression?.memberName ?? n.expression?.name ?? '')).some(
      (m) => [...referencedIds(m)].some((id) => ids.has(id)) || collect(m, (x) => x === call).length > 0,
    );
  walk(fn.body, (c, parents) => {
    if (c.nodeType !== 'FunctionCall' || c.expression?.nodeType !== 'MemberAccess' || !RATE_FNS.test(c.expression.memberName)) return;
    const target = c.expression.expression;
    if (!typeOf(target).startsWith('contract ') || nodeText(target) === 'this') return;
    const parent = parents[parents.length - 1];
    const local = parent?.nodeType === 'VariableDeclarationStatement' ? parent.declarations?.[0]?.id : undefined;
    if (bounded(new Set(local === undefined ? [] : [local]), c) || keepsBooks(c, byId, nodeText, links)) return;
    add('4626-ORACLE', c, `${nodeText(c.expression)}(…) is the vault's live exchange rate; a donation can move it within one transaction.`);
  });
  // The same call made by hand: vault.staticcall(abi.encodeWithSignature("convertToAssets(uint256)", 1e18))
  for (const c of calls(fn.body)) {
    const signature = c.expression?.memberName === 'encodeWithSignature' ? String(c.arguments?.[0]?.value ?? '') : '';
    if (RATE_FNS.test(signature.split('(')[0]))
      add('4626-ORACLE', c, `${signature} is the vault's live exchange rate; a donation can move it within one transaction.`);
  }
  // The same rate worked out by hand: the vault's totalAssets() over its totalSupply().
  const outside = (name: RegExp) =>
    calls(fn.body).find(
      (c) => c.expression?.nodeType === 'MemberAccess' && name.test(c.expression.memberName) && typeOf(c.expression.expression).startsWith('contract '),
    );
  const assets = outside(/^(totalAssets|totalUnderlying|getTotalPooledEther)$/);
  const supply = outside(/^(totalSupply|totalShares|getTotalShares)$/);
  if (!assets || !supply) return;
  // Both from the same place, however it is cast.
  const from = (c: Node) => {
    const e = c.expression.expression as Node;
    return nodeText(e.nodeType === 'FunctionCall' && e.kind === 'typeConversion' ? e.arguments[0] : e);
  };
  const locals = [assets, supply]
    .map((c) => collect(fn.body, (n) => n.nodeType === 'VariableDeclarationStatement' && n.initialValue === c)[0]?.declarations?.[0]?.id)
    .filter((id) => id !== undefined);
  if (from(assets) !== from(supply) || from(assets) === 'this' || bounded(new Set(locals), assets)) return;
  add('4626-ORACLE', assets, `${from(assets)}'s total assets over its supply is its live exchange rate; a donation can move it within one transaction.`);
}
