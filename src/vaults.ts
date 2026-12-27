// Rules about a whole vault: what its public functions do once inheritance, overrides, helpers and
// libraries are taken together. Each one is a mistake that has emptied a real vault (see backtest/).
import type { Severity } from './detectors';
import { collect, referencedIds, rootDeclaration, typeOf, walk, type Node } from './ast';
import { bound, calleeName, calleeOf, calls, effective, expand, isPublic, params, refersTo, type Scope } from './scope';

export interface VaultCtx {
  contract: Node;
  /** Linearised bases, most derived first; the contract itself is the first. */
  bases: Node[];
  byId: Map<number, Node>;
  nodeText: (n: Node) => string;
  /** True for code in the audited files (not in a library they import). */
  own: (n: Node) => boolean;
  report: (rule: string, at: Node, fn?: Node, message?: string, severity?: Severity) => void;
}

const THIS = /^(payable\()?(address\()?this\)?\)?$/;
const strip = (t: string) => t.replace(/\s+/g, '');
const isDefault = (b: Node) => b.name === 'ERC4626' || b.name === 'ERC4626Upgradeable';

export function checkVault(ctx: VaultCtx): void {
  ownerAuth(ctx);
  unpaidShares(ctx);
  shareValue(ctx);
}

const paths = (ctx: VaultCtx, fn: Node) => expand(fn, ctx.byId, ctx.nodeText, ctx.bases);

/**
 * What an expression stands for, through locals and helper parameters that only rename it:
 * `address bold = asset();` then `IERC20(bold)` is `asset()`, `address sender = msg.sender;` is `msg.sender`.
 */
function resolved(ctx: VaultCtx, scope: Scope, n: Node, depth = 0): string {
  const inner = n.nodeType === 'FunctionCall' && n.kind === 'typeConversion' ? (n.arguments?.[0] as Node | undefined) : undefined;
  if (inner) return resolved(ctx, scope, inner, depth);
  const t = bound(scope, ctx.nodeText(n));
  if (depth > 6 || n.nodeType !== 'Identifier') return t;
  const given = scope.given.get(n.referencedDeclaration);
  if (given) return resolved(ctx, given.scope, given.node, depth + 1);
  for (const s of collect(scope.body, (x) => x.nodeType === 'VariableDeclarationStatement' && x.declarations?.length === 1)) {
    const init = s.initialValue as Node | undefined;
    if (s.declarations[0]?.id === n.referencedDeclaration && init) return resolved(ctx, scope, init, depth + 1);
  }
  return t;
}

// ---------- who may take shares out ----------

const SENDER = /\bmsg\.sender\b|\b_msgSender\(\)|\b_?msgSender\(\)/;
/** Functions whose job is to decide whether someone may act for someone else. */
const AUTHORISES = /allow|auth|operator|spend|approv|permit|valid|check|can[A-Z]|only|role|sign|require|restrict|whitelist|guard/i;

/**
 * withdraw(assets, receiver, owner) and redeem(shares, receiver, owner) burn the owner's shares and
 * pay the receiver. EIP-4626 lets the owner call them, or someone the owner approved. An override
 * that forgets to ask lets anyone empty every account (YieldCore RWAVault, April 2026).
 */
function ownerAuth(ctx: VaultCtx) {
  const seen = new Set<number>();
  for (const name of ['withdraw', 'redeem']) {
    const fn = effective(ctx.bases, name, ['uint256', 'address', 'address']);
    if (!fn || !isPublic(fn)) continue;
    const owner = params(fn)[2];
    // `controller` marks an asynchronous claim, which 7540-AUTH covers.
    if (!owner?.name || owner.name === 'controller') continue;
    const scopes = paths(ctx, fn);
    const refersOwner = (n: Node | undefined) => !!n && [...referencedIds(n)].some((id) => refersTo(scopes, id, owner.id));
    const isSender = (s: Scope, n: Node | undefined) => !!n && SENDER.test(resolved(ctx, s, n));

    // Where the owner's shares go: a burn or a transfer from the owner, or a balance written directly.
    let taken: { scope: Scope; at: Node } | undefined;
    let asked = false;
    for (const s of scopes) {
      const events = new Set(collect(s.body, (n) => n.nodeType === 'EmitStatement' || n.nodeType === 'RevertStatement').flatMap((e) => calls(e)));
      for (const c of calls(s.body)) {
        if (events.has(c)) continue;
        const args = (c.arguments ?? []) as Node[];
        const what = calleeName(c);
        if (/^_?(burn|burnFrom|burnShares|transferFrom|safeTransferFrom|transfer|update|seize)/i.test(what) && args.some(refersOwner))
          taken ??= { scope: s, at: c };
        // Handed to something that is given both and is there to decide, or that runs outside this code.
        const target = ctx.byId.get(calleeOf(c)?.referencedDeclaration);
        const outside = target?.nodeType === 'FunctionDefinition' && !target.body && !/^_?(withdraw|redeem|burn|transfer)/i.test(what);
        if ((AUTHORISES.test(what) || outside) && args.some(refersOwner) && args.some((a) => isSender(s, a))) asked = true;
      }
      for (const n of collect(s.body, (x) => x.nodeType === 'Assignment' && x.leftHandSide?.nodeType === 'IndexAccess'))
        if (refersOwner(n.leftHandSide.indexExpression) && /^uint/.test(typeOf(n.leftHandSide)) && ['-=', '='].includes(n.operator))
          taken ??= { scope: s, at: n };
      for (const n of collect(s.body, (x) => x.nodeType === 'BinaryOperation' && ['==', '!='].includes(x.operator))) {
        const [a, b] = [n.leftExpression as Node, n.rightExpression as Node];
        // owner against sender; or the sender against a fixed account, which restricts the function.
        if ((isSender(s, a) && !/tx\.origin/.test(ctx.nodeText(b))) || (isSender(s, b) && !/tx\.origin/.test(ctx.nodeText(a)))) asked = true;
      }
      // isOperator[owner][msg.sender], allowance[owner][msg.sender], isKeeper[msg.sender]
      for (const n of collect(s.body, (x) => x.nodeType === 'IndexAccess')) {
        if (!isSender(s, n.indexExpression)) continue;
        if (refersOwner(n.baseExpression) || typeOf(n) === 'bool') asked = true;
      }
      // A modifier that looks at the sender at all: onlyRole, onlyOwner, …
      if (s.of.nodeType === 'ModifierDefinition' && SENDER.test(ctx.nodeText(s.body))) asked = true;
      if (/^_?(check(Role|Owner|Can|Access)|only)/i.test(s.of.name ?? '')) asked = true;
    }
    if (!taken || asked) continue;
    // Point at the vault's own code: the override itself, or the helper that dropped the check.
    const at = [fn, ...scopes.map((s) => s.of)].find((f) => f.nodeType === 'FunctionDefinition' && ctx.own(f));
    if (!at || seen.has(at.id)) continue;
    seen.add(at.id);
    ctx.report(
      '4626-AUTH',
      at,
      at,
      `${name}() takes the shares of "${owner.name}" without checking that msg.sender is ${owner.name} or has an allowance from them. Anyone can withdraw anyone's deposit to themselves.`,
    );
  }
}

// ---------- shares that nobody paid for ----------

/** Calls to another contract, or to a token library, that can bring the assets in. */
const PAYS = /transferFrom|pull|receive|collect|take|join|wrap|lock|stake|permit|debit|settle|supply|charge|fund|contribut/i;

/**
 * deposit() and mint() must take the assets before they hand out shares. When _deposit is overridden
 * for one route in (say, Ether) and the inherited mint() still leads to it, shares are free.
 */
function unpaidShares(ctx: VaultCtx) {
  const seen = new Set<number>();
  for (const name of ['deposit', 'mint']) {
    const fn = effective(ctx.bases, name, ['uint256', 'address']);
    if (!fn || !isPublic(fn) || fn.stateMutability === 'payable') continue;
    const scopes = paths(ctx, fn);
    if (!scopes.some((s) => ctx.own(s.of))) continue;
    let minted: Scope | undefined;
    let paid = false;
    for (const s of scopes) {
      if (/\bmsg\.value\b/.test(ctx.nodeText(s.body))) paid = true;
      for (const c of calls(s.body)) {
        const what = calleeName(c);
        const outside = calleeOf(c)?.nodeType === 'MemberAccess';
        // The token's own mint(address, amount); vaults also name their entry point _mint(shares, receiver).
        if (/^_mint/.test(what) && /^address/.test(typeOf(c.arguments?.[0]))) minted ??= s;
        // Moving shares around with _transfer is not a payment; a call that leaves this contract may be.
        else if (
          outside &&
          (PAYS.test(what) || /^(deposit|onDeposit|enter|invest|allocate|execute|call|delegatecall|functionCall|functionDelegateCall)$/i.test(what))
        )
          paid = true;
      }
    }
    if (!minted || paid) continue;
    const at = [minted.of, ...scopes.map((s) => s.of)].find(
      (f) => f.nodeType === 'FunctionDefinition' && ctx.own(f) && !['view', 'pure'].includes(f.stateMutability),
    );
    if (!at || seen.has(at.id)) continue;
    seen.add(at.id);
    ctx.report(
      '4626-UNPAID',
      at,
      at,
      `${name}() ${at.name === name ? '' : `is still open to anyone and ends up in this ${at.name}(). It `}mints shares, but nothing on the way takes the assets from the caller.`,
    );
  }
}

// ---------- what a share is worth ----------

/** Prices that come from a market or a feed. They can be wrong, late or moved. */
const FEED = /quote|price|usd|latestAnswer|latestRound|consult|twap|slot0|valueOf|getValue|worth|getAmountOut/i;
/** What a token says it is itself redeemable for. */
const REDEMPTION = /convertTo|previewRedeem|exchangeRate|toAssets|toUnderlying|getRate|virtualPrice|virtual_price|perShare|PerFullShare|ByShares/i;
/** Names a vault gives its own value; share prices are computed from them. */
const NAV = ['totalAssets', 'balance', 'totalValue', 'totalUnderlying', 'balanceOfY'];

/** Names the vault uses for its asset: `asset()`, and whatever that returns. */
function assetNames(ctx: VaultCtx): Set<string> {
  const names = new Set([
    'asset()',
    'asset',
    '_asset',
    'ASSET',
    '_asset()',
    'underlying',
    'underlying()',
    '_underlying',
    'want',
    'want()',
    'token',
    'baseAsset',
  ]);
  for (const getter of ['asset', 'underlying', 'want']) {
    const fn = effective(ctx.bases, getter, []);
    if (!fn) continue;
    for (const s of paths(ctx, fn))
      for (const id of referencedIds(s.body)) {
        const d = ctx.byId.get(id);
        if (d?.nodeType === 'VariableDeclaration' && d.stateVariable) names.add(d.name);
      }
  }
  return names;
}

interface Held {
  scope: Scope;
  call: Node;
  /** What is counted, as the vault names it. */
  token: string;
}

/** Every `X.balanceOf(address(this))` that goes into a function's result. */
function liveBalances(ctx: VaultCtx, scopes: Scope[]): Held[] {
  const out: Held[] = [];
  for (const scope of scopes)
    for (const call of calls(scope.body)) {
      const callee = calleeOf(call);
      if (callee?.nodeType !== 'MemberAccess' || callee.memberName !== 'balanceOf' || call.arguments?.length !== 1) continue;
      if (!THIS.test(strip(bound(scope, ctx.nodeText(call.arguments[0]))))) continue;
      // Its own shares are not an asset.
      const token = resolved(ctx, scope, callee.expression);
      if (/^(address\()?this\)?$/.test(strip(token))) continue;
      out.push({ scope, call, token });
    }
  return out;
}

function shareValue(ctx: VaultCtx) {
  const nav = NAV.map((name) => effective(ctx.bases, name, [])).find((f) => f && isPublic(f) && /^uint/.test(typeOf(f.returnParameters?.parameters?.[0])));
  if (!nav) return;
  const isVault = ['deposit', 'mint', 'convertToShares', 'previewDeposit', 'withdraw', 'redeem', 'disembark', 'totalAssets'].some((n) =>
    effective(ctx.bases, n),
  );
  if (!isVault) return;
  const scopes = paths(ctx, nav);
  const assets = assetNames(ctx);
  const held = liveBalances(ctx, scopes);
  const isAsset = (h: Held) => assets.has(strip(h.token)) || /\basset(\(\))?$/i.test(strip(h.token));

  // The vault counts another token it holds, at a price or at that token's own rate. Whoever sends some
  // in lifts the share price for everyone at once, and redeems, or borrows, before anyone can react.
  const others = held.filter((h) => ctx.own(h.scope.of) && !isAsset(h));
  // Calls that leave the contract first: `feed.getQuote(…)` says more than the helper around it.
  const leaves = (c: Node) => /^contract /.test(typeOf(calleeOf(c)?.expression));
  const callsIn = scopes
    .flatMap((s) => calls(s.body))
    .filter((c) => calleeName(c) !== 'balanceOf')
    .sort((a, b) => Number(leaves(b)) - Number(leaves(a)));
  const feed = callsIn.find((c) => FEED.test(calleeName(c)) && !REDEMPTION.test(calleeName(c)));
  const rate = callsIn.find((c) => REDEMPTION.test(calleeName(c)));
  if (others.length && (feed ?? rate)) {
    const h = others[0];
    const token = strip(ctx.nodeText(calleeOf(h.call)!.expression));
    ctx.report(
      '4626-NAV',
      h.call,
      h.scope.of,
      `${nav.name}() counts every ${token} the contract holds, valued with ${calleeName((feed ?? rate)!)}(). Anyone can send some in and lift the share price within one transaction.`,
      // At its own redemption rate a donation costs what it adds; at a quoted price it may not.
      feed ? 'high' : 'medium',
    );
  }

  // The vault counts its own asset by balance: the classic first-depositor inflation attack.
  const donated = held.filter(isAsset);
  if (!donated.length || !effective(ctx.bases, 'deposit')) return;
  const oz = ctx.bases.find((b) => isDefault(b) && b.nodes.some((n: Node) => n.name === '_decimalsOffset'));
  if (isSeeded(ctx)) return;
  const mine = donated.find((h) => ctx.own(h.scope.of));
  if (mine && !hasOffset(ctx)) ctx.report('4626-DONATION', mine.call, mine.scope.of);
  if (oz && !hasOffset(ctx)) ctx.report('4626-OFFSET', ctx.contract, undefined, `${ctx.contract.name} inherits ERC4626 without overriding _decimalsOffset().`);
}

/** Virtual shares: an override of OpenZeppelin's hook that is not zero, or a constant added to the supply by hand. */
function hasOffset(ctx: VaultCtx): boolean {
  const offset = effective(ctx.bases, '_decimalsOffset', []);
  if (offset && ctx.own(offset) && !/\breturn\s+0\s*;/.test(ctx.nodeText(offset.body))) return true;
  for (const name of ['convertToShares', '_convertToShares', 'previewDeposit']) {
    const fn = effective(ctx.bases, name);
    if (!fn || !ctx.own(fn)) continue;
    for (const s of paths(ctx, fn))
      if (
        ctx.own(s.of) &&
        collect(
          s.body,
          (n) =>
            n.nodeType === 'BinaryOperation' &&
            n.operator === '+' &&
            [n.leftExpression, n.rightExpression].some((x: Node) => /supply/i.test(ctx.nodeText(x))) &&
            [n.leftExpression, n.rightExpression].some((x: Node) => isConstant(ctx, x)),
        ).length
      )
        return true;
  }
  return false;
}

const isConstant = (ctx: VaultCtx, n: Node | undefined): boolean => {
  if (!n) return false;
  if (/^(int_const|rational_const)/.test(typeOf(n)) || n.nodeType === 'Literal') return true;
  if (n.nodeType === 'BinaryOperation') return isConstant(ctx, n.leftExpression) || isConstant(ctx, n.rightExpression);
  const d = n.nodeType === 'Identifier' ? ctx.byId.get(n.referencedDeclaration) : undefined;
  return !!d && d.nodeType === 'VariableDeclaration' && (d.constant || d.mutability === 'immutable');
};

/** A vault that can never be nearly empty: shares minted at setup, or a floor on the supply. */
function isSeeded(ctx: VaultCtx): boolean {
  for (const b of ctx.bases)
    for (const f of b.nodes as Node[]) {
      if (f.nodeType !== 'FunctionDefinition' || !f.body || !ctx.own(f)) continue;
      const setup =
        f.kind === 'constructor' ||
        /^_{0,2}initiali[sz]e/i.test(f.name) ||
        /initializer/.test((f.modifiers ?? []).map((m: Node) => m.modifierName?.name).join());
      if (setup && calls(f.body).some((c) => /^_?_?(mint|deposit)/.test(calleeName(c)))) return true;
    }
  const deposit = effective(ctx.bases, 'deposit');
  return (
    !!deposit &&
    paths(ctx, deposit).some((s) =>
      collect(s.body, (n) => n.nodeType === 'BinaryOperation' && ['<', '<=', '>', '>='].includes(n.operator)).some(
        (n) => /supply|shares/i.test(resolved(ctx, s, n.leftExpression) + resolved(ctx, s, n.rightExpression)) && /MIN|DEAD|LOCK/.test(ctx.nodeText(n)),
      ),
    )
  );
}

// ---------- prices that round to zero ----------

const PRICE = /price|rate|convertTo|preview|quote|latest|peek|perShare|answer/i;

/**
 * `1e36 / oracle.getPrice()` is zero once the price passes 1e36, and a loan checked against a zero
 * rate is always healthy (Resupply, June 2025). Reported unless the function compares either number.
 */
export function checkInvertedPrice(fn: Node, byId: Map<number, Node>, nodeText: (n: Node) => string, add: (rule: string, at: Node, message?: string) => void) {
  if (!fn.body) return;
  const constant = (n: Node | undefined): boolean =>
    !!n &&
    (/^int_const/.test(typeOf(n)) ||
      (n.nodeType === 'Identifier' && !!byId.get(n.referencedDeclaration)?.constant) ||
      (n.nodeType === 'BinaryOperation' && constant(n.leftExpression) && constant(n.rightExpression)));
  const outside = (n: Node | undefined): Node | undefined =>
    n &&
    calls(n).find((c) => {
      const callee = calleeOf(c);
      return callee?.nodeType === 'MemberAccess' && /^contract /.test(typeOf(callee.expression)) && PRICE.test(callee.memberName);
    });
  const fromPrice = new Map<number, Node>();
  for (const s of collect(fn.body, (n) => n.nodeType === 'VariableDeclarationStatement')) {
    const c = outside(s.initialValue);
    if (c) for (const d of s.declarations ?? []) if (d) fromPrice.set(d.id, c);
  }
  const compared = new Set<number>();
  for (const n of collect(fn.body, (x) => x.nodeType === 'BinaryOperation' && ['<', '<=', '>', '>=', '==', '!='].includes(x.operator)))
    for (const id of referencedIds(n)) compared.add(id);
  for (const c of calls(fn.body)) if (/^(min|max|clamp|bound)$/i.test(calleeName(c))) for (const id of referencedIds(c)) compared.add(id);
  walk(fn.body, (n, parents) => {
    if (n.nodeType !== 'BinaryOperation' || n.operator !== '/' || !constant(n.leftExpression)) return;
    const d = n.rightExpression as Node;
    const price = outside(d) ?? (d.nodeType === 'Identifier' ? fromPrice.get(d.referencedDeclaration) : undefined);
    if (!price) return;
    // The value the quotient ends up in, and the price itself: is either one ever checked?
    const parent = parents.at(-1);
    const into =
      parent?.nodeType === 'Assignment'
        ? rootDeclaration(parent.leftHandSide)
        : parent?.nodeType === 'VariableDeclarationStatement'
          ? parent.declarations?.[0]?.id
          : undefined;
    const zeroChecked = collect(fn.body, (x) => x.nodeType === 'BinaryOperation' && /^(==|!=|>|<|>=|<=)$/.test(x.operator)).some((x) => {
      const sides = [x.leftExpression, x.rightExpression] as Node[];
      return (
        sides.some((s) => constant(s)) &&
        sides.some((s) => [...referencedIds(s)].some((id) => id === into || (d.nodeType === 'Identifier' && id === d.referencedDeclaration)))
      );
    });
    if (zeroChecked) return;
    add(
      '4626-INVERTED',
      n,
      `${nodeText(n.leftExpression)} divided by ${calleeName(price)}() is zero once the price is larger, and nothing here checks for it. A zero rate makes any loan look covered.`,
    );
  });
}
