// Rules about a whole vault: what its public functions do once inheritance, overrides, helpers and
// libraries are taken together. Each one is a mistake that has emptied a real vault (see backtest/).
import type { Severity } from './detectors';
import { collect, referencedIds, rootDeclaration, typeOf, walk, type Node } from './ast';
import { lateBurn, lateYield, paidFirst, signedInPart } from './order';
import { basesOf } from './tokens';
import { bound, calleeName, calleeOf, calls, effective, expand, isPublic, params, refersTo, type Links, type Scope } from './scope';

export interface VaultCtx {
  contract: Node;
  /** Linearised bases, most derived first; the contract itself is the first. */
  bases: Node[];
  byId: Map<number, Node>;
  nodeText: (n: Node) => string;
  /** True for code in the audited files (not in a library they import). */
  own: (n: Node) => boolean;
  report: (rule: string, at: Node, fn?: Node, message?: string, severity?: Severity, path?: Step[]) => void;
  /** Where calls to other contracts go, as far as that is known. */
  links: Links;
  /** Where the contract is deployed, if it is. */
  self?: string;
  /** File, line and text of a node, for a finding that crosses contracts. */
  where: (n: Node) => { file: string; line: number; code: string };
}

type Reading = Pick<VaultCtx, 'byId' | 'nodeText'>;

/** One contract on the way from the vault to the mistake. */
export interface Step {
  contract: string;
  address?: string;
  function: string;
  file: string;
  line: number;
  code: string;
}

const THIS = /^(payable\()?(address\()?this\)?\)?$/;
const strip = (t: string) => t.replace(/\s+/g, '');
const isDefault = (b: Node) => b.name === 'ERC4626' || b.name === 'ERC4626Upgradeable';

export function checkVault(ctx: VaultCtx): void {
  ownerAuth(ctx);
  unpaidShares(ctx);
  shareValue(ctx);
  openDoors(ctx);
}

const paths = (ctx: VaultCtx, fn: Node) => expand(fn, ctx.byId, ctx.nodeText, ctx.bases);

/**
 * What an expression stands for, through locals and helper parameters that only rename it:
 * `address bold = asset();` then `IERC20(bold)` is `asset()`, `address sender = msg.sender;` is `msg.sender`.
 */
export function resolved(ctx: Reading, scope: Scope, n: Node, depth = 0): string {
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

export const SENDER = /\bmsg\.sender\b|\b_msgSender\(\)|\b_?msgSender\(\)/;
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
    // A function only the owner or a router may call can count on being paid some other way.
    if (!minted || paid || !openToAnyone(ctx, scopes)) continue;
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

/**
 * Virtual shares: an override of OpenZeppelin's hook that is not zero, or a constant added to the supply by
 * hand (`supply + 1e6`, `supply += VIRTUAL`), here or in the share token that the vault leaves the sum to.
 */
function hasOffset(ctx: VaultCtx): boolean {
  const offset = effective(ctx.bases, '_decimalsOffset', []);
  if (offset && ctx.own(offset) && !/\breturn\s+0\s*;/.test(ctx.nodeText(offset.body))) return true;
  const isSupply = (n: Node) => /supply/i.test(ctx.nodeText(n));
  const adds = (body: Node) =>
    collect(body, (n) => {
      if (n.nodeType === 'Assignment') return n.operator === '+=' && isSupply(n.leftHandSide) && isConstant(ctx, n.rightHandSide);
      const sides = n.nodeType === 'BinaryOperation' && n.operator === '+' ? [n.leftExpression, n.rightExpression] : [];
      return sides.some(isSupply) && sides.some((x: Node) => isConstant(ctx, x));
    }).length > 0;
  for (const name of ['convertToShares', '_convertToShares', 'previewDeposit']) {
    const fn = effective(ctx.bases, name);
    if (!fn || !ctx.own(fn)) continue;
    for (const s of paths(ctx, fn)) {
      if (!ctx.own(s.of)) continue;
      if (adds(s.body)) return true;
      for (const c of calls(s.body)) {
        const asked = ctx.byId.get(calleeOf(c)?.referencedDeclaration);
        const type = outward(c) && asked?.nodeType === 'FunctionDefinition' && asked.body ? ctx.byId.get(asked.scope) : undefined;
        if (type && expand(asked!, ctx.byId, ctx.nodeText, basesOf(type, ctx.byId)).some((x) => ctx.own(x.of) && adds(x.body))) return true;
      }
    }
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

// ---------- what anyone can make the vault do ----------

/** One condition for the call to go on: at least one of `any` has to be true (`holds`), or at least one has to be false. */
interface Condition {
  any: Node[];
  holds: boolean;
}
/** Conditions that have to hold for the call to go on. A `require(a && b)` gives both; `if (a || b) revert` gives neither a nor b. */
function conditions(body: Node, nodeText: (n: Node) => string): Condition[] {
  const split = (n: Node, op: string): Node[] =>
    n.nodeType === 'TupleExpression' && n.components?.length === 1
      ? split(n.components[0], op)
      : n.nodeType === 'BinaryOperation' && n.operator === op
        ? [...split(n.leftExpression, op), ...split(n.rightExpression, op)]
        : [n];
  const stops = (n: Node | undefined) =>
    !!n && collect(n, (x) => x.nodeType === 'RevertStatement' || (x.nodeType === 'FunctionCall' && /^(revert|require)$/.test(calleeName(x)))).length > 0;
  // "Only the whitelist, until block N" ends by itself.
  const passing = new Set(
    collect(body, (n) => n.nodeType === 'IfStatement' && /^block\.(number|timestamp) *<=? *[\w.]+$/.test(nodeText(n.condition))).flatMap((f) =>
      calls(f.trueBody),
    ),
  );
  const out: Condition[] = [];
  for (const c of calls(body))
    if (/^(require|assert)$/.test(calleeName(c)) && c.arguments?.[0] && !passing.has(c))
      for (const part of split(c.arguments[0], '&&')) out.push({ any: split(part, '||'), holds: true });
  for (const f of collect(body, (n) => n.nodeType === 'IfStatement')) {
    if (calls(f.trueBody).some((c) => passing.has(c))) continue;
    if (stops(f.trueBody)) for (const part of split(f.condition, '||')) out.push({ any: split(part, '&&'), holds: false });
    // modifier only() { if (msg.sender == owner) _; }
    else if (collect(f.trueBody, (n) => n.nodeType === 'PlaceholderStatement').length)
      for (const part of split(f.condition, '&&')) out.push({ any: split(part, '||'), holds: true });
  }
  return out;
}
export const gates = (body: Node, nodeText: (n: Node) => string): Node[][] => conditions(body, nodeText).map((c) => c.any);

/** Names of accounts that a contract trusts, and of lists that ordinary users are on. */
const TRUSTED = /ward|role|auth|admin|owner|govern|guardian|keeper|operator|manager|strategist|curator|minter|relayer|bridge|canCall/i;
const MANY = /white|allow|kyc|member|investor|holder|deposit|eligib|user|balance|share|stake|accredit|verified/i;
const ONLY_SENDER = new RegExp(`^(${SENDER.source})$`);

/**
 * True when only accounts that the contract chose can call: a fixed address, or a list of trusted ones,
 * kept as a flag (`isKeeper[msg.sender]`) or as a number (`wards[msg.sender] == 1`). What the caller
 * writes cannot choose the account, and a whitelist of users does not count: being on it says who
 * somebody is, not that they may act for someone else.
 */
export function trustedOnly(ctx: Reading, scopes: Scope[]): boolean {
  const written = params(scopes[0].of).map((p) => p.id);
  const fromCaller = (n: Node) => [...referencedIds(n)].some((id) => written.some((p) => refersTo(scopes, id, p)));
  const trusts = (s: Scope, n: Node, holds: boolean, depth = 0): boolean => {
    const sender = (x: Node | undefined) => !!x && ONLY_SENDER.test(resolved(ctx, s, x));
    /** wards[msg.sender], isKeeper[pool][msg.sender], _roles[ROLE].members[msg.sender] */
    const listed = (x: Node | undefined): boolean => {
      if (x?.nodeType !== 'IndexAccess' || fromCaller(x)) return false;
      const list = ctx.nodeText(x.baseExpression);
      return (sender(x.indexExpression) && (!MANY.test(list) || /role/i.test(list))) || listed(x.baseExpression);
    };
    if (n.nodeType === 'TupleExpression' && n.components?.length === 1) return trusts(s, n.components[0], holds, depth);
    if (n.nodeType === 'UnaryOperation' && n.operator === '!') return trusts(s, n.subExpression, !holds, depth);
    if (n.nodeType === 'IndexAccess') return holds && typeOf(n) === 'bool' && listed(n);
    if (n.nodeType === 'BinaryOperation')
      return [
        [n.leftExpression, n.rightExpression],
        [n.rightExpression, n.leftExpression],
      ].some(([a, b]: Node[]) => {
        const same = n.operator === '==' ? holds : n.operator === '!=' ? !holds : undefined;
        if (sender(a)) return !!same && !sender(b) && !fromCaller(b) && !/tx\.origin|^0$|^address\(0/.test(resolved(ctx, s, b));
        if (!listed(a)) return false;
        const value = /^(?:int_const (\d+)|bool)$/.exec(typeOf(b));
        if (value && !value[1]) return same === (ctx.nodeText(b) === 'true');
        // On a list is 1, or a constant with a name. "Not zero" is said about balances too, so there the name has to help.
        if (value?.[1] === '0') return TRUSTED.test(ctx.nodeText(a)) && (n.operator === '>' ? holds && a === n.leftExpression : same === false);
        return !!same && (!!value || !!ctx.byId.get(b.referencedDeclaration)?.constant);
      });
    if (n.nodeType !== 'FunctionCall' || n.kind === 'typeConversion' || fromCaller(n)) return false;
    // hasRole(KEEPER, msg.sender) is told who asks; isOwner() looks for itself.
    const name = calleeName(n);
    if ((n.arguments ?? []).some(sender)) return holds && TRUSTED.test(name) && !/white|allow/i.test(name);
    const inside = scopes.find((x) => x.from?.call === n);
    const answers = inside ? collect(inside.body, (x) => x.nodeType === 'Return') : [];
    return answers.length === 1 && !!answers[0].expression && depth < 4 && trusts(inside!, answers[0].expression, holds, depth + 1);
  };
  return scopes.some(
    (s) =>
      conditions(s.body, ctx.nodeText).some(({ any, holds }) => any.every((n) => trusts(s, n, holds))) ||
      // _checkCanCall(msg.sender, msg.data)
      collect(s.body, (n) => n.nodeType === 'ExpressionStatement' && n.expression?.nodeType === 'FunctionCall').some(
        ({ expression: c }) =>
          /^_?(check|enforce|require|only|assert)/i.test(calleeName(c)) &&
          TRUSTED.test(calleeName(c)) &&
          !fromCaller(c) &&
          (c.arguments ?? []).some((x: Node) => ONLY_SENDER.test(resolved(ctx, s, x))),
      ),
  );
}

/**
 * True when nothing on the way can stop a stranger. A branch on msg.sender stops nobody, and neither does a
 * whitelist that a flag turns off. `msg.sender == tx.origin` and isContract() keep contracts out, not people.
 */
export function openToAnyone(ctx: Reading, scopes: Scope[]): boolean {
  if (trustedOnly(ctx, scopes)) return false;
  const DECIDES = /role|auth|allowed|canCall|operator|keeper|owner|admin|govern|whitelist|permission|manager|strategist/i;
  for (const s of scopes) {
    const sender = (n: Node | undefined) => !!n && SENDER.test(resolved(ctx, s, n));
    const asks = (n: Node): boolean => {
      if (/tx\.origin|address\(0\)/.test(ctx.nodeText(n))) return false;
      if (n.nodeType === 'UnaryOperation') return asks(n.subExpression);
      if (n.nodeType === 'BinaryOperation' && ['==', '!='].includes(n.operator))
        return sender(n.leftExpression) || sender(n.rightExpression) || asks(n.leftExpression) || asks(n.rightExpression);
      if (n.nodeType === 'IndexAccess') return typeOf(n) === 'bool' && (sender(n.indexExpression) || asks(n.baseExpression));
      if (n.nodeType !== 'FunctionCall') return false;
      // isOwner() looks at the sender itself; hasRole(KEEPER, msg.sender) is told.
      const target = ctx.byId.get(calleeOf(n)?.referencedDeclaration);
      return (
        (DECIDES.test(calleeName(n)) && (n.arguments ?? []).some(sender)) || (!n.arguments?.length && !!target?.body && SENDER.test(ctx.nodeText(target.body)))
      );
    };
    if (gates(s.body, ctx.nodeText).some((any) => any.every(asks))) return false;
    for (const st of collect(s.body, (n) => n.nodeType === 'ExpressionStatement' && n.expression?.nodeType === 'FunctionCall')) {
      const c = st.expression as Node;
      if (/check|enforce|require|only|assert/i.test(calleeName(c)) && DECIDES.test(calleeName(c)) && (c.arguments ?? []).some(sender)) return false;
    }
    // Whoever signed it decides.
    if (calls(s.body).some((c) => /recover|isValidSignature|verify(?!Call)/i.test(calleeName(c)))) return false;
  }
  return true;
}

const TRADES = /^(swap\w*|exchange(_underlying|_multiple)?|add_liquidity|addLiquidity\w*|remove_liquidity\w*|removeLiquidity\w*|exactInput\w*)$/;
/** What a pool says something is worth right now. One large trade changes the answer, and a second one changes it back. */
export const SPOT =
  /^(get_dy(_underlying)?|calc_withdraw_one_coin|calc_token_amount|getReserves|slot0|getAmountsOut|getAmountOut|quoteExactInput\w*|getSpotPrice\w*|spotPrice)$/;
/** Functions that say what a vault, a strategy or a share is worth. */
export const VALUE = [
  ...NAV,
  'investedUnderlyingBalance',
  'underlyingBalanceWithInvestment',
  'estimatedTotalAssets',
  'balanceOfPool',
  'pricePerShare',
  'getPricePerFullShare',
  'convertToAssets',
  'getTvl',
  'assetPrice',
  'lpPrice',
];

const outward = (c: Node) => /^contract /.test(typeOf(calleeOf(c)?.expression));
const PAY_OUT = /^(safeTransfer|transfer|safeTransferETH|sendValue)$/;

function openDoors(ctx: VaultCtx) {
  const has = (...names: string[]) => names.some((n) => effective(ctx.bases, n));
  const vault = (has('deposit', 'mint') && has('withdraw', 'redeem', 'burn')) || has('totalAssets');
  // A strategy holds the vault's money, and its harvest is usually open to everyone.
  const strategy = has('harvest', 'compound', 'tend', 'reinvest', 'investedUnderlyingBalance', 'estimatedTotalAssets');
  if (!vault && !strategy) return;

  const seen = new Set<string>();
  for (const b of ctx.bases)
    for (const fn of b.nodes as Node[]) {
      if (fn.nodeType !== 'FunctionDefinition' || !fn.body || fn.kind !== 'function' || !isPublic(fn) || !ctx.own(fn)) continue;
      const key = `${fn.name}(${params(fn).map((p) => typeOf(p))})`;
      if (seen.has(key)) continue; // overridden further down
      seen.add(key);
      if (['view', 'pure'].includes(fn.stateMutability)) continue;
      const scopes = paths(ctx, fn);
      const open = openToAnyone(ctx, scopes);
      if (vault) unburned(ctx, fn, scopes);
      if (open && vault) callerData(ctx, fn, scopes);
      const traded = open && noMinimum(ctx, fn, scopes);
      // Also behind a router: the money is that of the account it names.
      if (
        !traded &&
        (open || params(fn).some((p) => typeOf(p) === 'address' && /account|user|owner|holder|receiver|recipient|depositor|borrower/i.test(p.name)))
      )
        zeroMinimum(ctx, fn, scopes);
      if (vault) lateBurn(ctx, fn, scopes);
      if (vault && open) paidFirst(ctx, fn, scopes);
      // Also for staking contracts whose way out has a name of its own (TokenVault calls it resolve).
      if (open) lateYield(ctx, fn, scopes);
      signedInPart(ctx, fn, scopes);
    }
  spotValue(ctx);
}

/**
 * The caller is paid for all the shares they hold, and still holds them afterwards
 * (Eleven Finance's emergencyBurn, June 2021: $4.5M).
 */
function unburned(ctx: VaultCtx, fn: Node, scopes: Scope[]) {
  const all = /^(?:convertToAssets|previewRedeem)?\(?balanceOf\((?:address\()?(?:msg\.sender|_msgSender\(\))\)?\)\)?$/;
  let paid: { scope: Scope; call: Node } | undefined;
  for (const s of scopes) {
    const events = new Set(collect(s.body, (n) => n.nodeType === 'EmitStatement').map((e) => e.eventCall as Node));
    for (const c of calls(s.body)) {
      if (events.has(c)) continue;
      const what = calleeName(c);
      const args = (c.arguments ?? []) as Node[];
      const inside = calleeOf(c)?.nodeType === 'Identifier' || /^super\b/.test(ctx.nodeText(calleeOf(c)!));
      if (/burn|withdraw/i.test(what) && (inside || /burn/i.test(what))) return;
      if (/^_?(transfer|transferFrom|update|debit|decrease)/i.test(what) && inside) return;
      if (PAY_OUT.test(what) && !inside && args.length >= 2 && SENDER.test(resolved(ctx, s, args.at(-2)!)) && all.test(strip(resolved(ctx, s, args.at(-1)!))))
        paid ??= { scope: s, call: c };
    }
  }
  if (!paid) return;
  // A balance written by hand counts as taking the shares.
  const written = scopes.some(
    (s) =>
      collect(
        s.body,
        (n) =>
          (n.nodeType === 'Assignment' && n.leftHandSide?.nodeType === 'IndexAccess' && SENDER.test(resolved(ctx, s, n.leftHandSide.indexExpression))) ||
          (n.nodeType === 'UnaryOperation' && n.operator === 'delete'),
      ).length,
  );
  if (written) return;
  ctx.report(
    '4626-UNBURNED',
    paid.call,
    fn,
    `${fn.name}() pays the caller for every share they hold and never takes the shares away. They can call it again, or withdraw as usual afterwards.`,
  );
}

/** The caller hands over the bytes of a call, and the vault makes that call itself, with its own tokens and approvals (sBOLD, November 2026: $3.43M). */
function callerData(ctx: VaultCtx, fn: Node, scopes: Scope[]) {
  if (/^(multicall|aggregate|batch)$/i.test(fn.name) || borrowed(ctx, scopes)) return;
  const holdsBytes = (t: Node | undefined): boolean => {
    if (!t) return false;
    if (t.nodeType === 'ArrayTypeName') return holdsBytes(t.baseType);
    if (t.nodeType === 'ElementaryTypeName') return t.name === 'bytes';
    const d = ctx.byId.get(t.referencedDeclaration ?? t.pathNode?.referencedDeclaration);
    return d?.nodeType === 'StructDefinition' && (d.members ?? []).some((m: Node) => holdsBytes(m.typeName));
  };
  if (!params(fn).some((p) => holdsBytes(p.typeName))) return;
  for (const s of scopes)
    for (const c of calls(s.body)) {
      const callee = calleeOf(c);
      const what = calleeName(c);
      if (!/^(call|functionCall|functionCallWithValue)$/.test(what) || callee?.nodeType !== 'MemberAccess') continue;
      const data = ((c.arguments ?? []) as Node[]).find((a) => /^bytes (memory|calldata)/.test(typeOf(a)));
      if (!data || /^abi\.encode/.test(resolved(ctx, s, data)) || data.nodeType === 'Literal') continue;
      const target = strip(resolved(ctx, s, what === 'call' || c.arguments.length < 2 ? callee.expression : c.arguments[0]));
      // A call back into itself keeps msg.sender's rights only through delegatecall, and is not this mistake.
      if (/^(address\()?this\)?$/.test(target)) continue;
      ctx.report(
        '4626-CALLDATA',
        c,
        s.of,
        `Anyone can call ${fn.name}() and choose the bytes the vault sends here. The call runs as the vault, with whatever it holds or has approved.`,
      );
      return;
    }
}

/**
 * True for code that runs only by delegatecall, in the caller's own proxy: `require(address(this) != self)`,
 * in a contract that keeps nothing itself. A vault behind a proxy has the same check (OpenZeppelin's
 * onlyProxy), but there the proxy is the vault.
 */
function borrowed(ctx: VaultCtx, scopes: Scope[]): boolean {
  const vars = ctx.bases.flatMap((b) => (b.nodes as Node[]).filter((n) => n.nodeType === 'VariableDeclaration' && n.stateVariable));
  if (vars.some((v) => !v.constant && v.mutability !== 'immutable')) return false;
  if (ctx.bases.some((b) => (b.nodes as Node[]).some((n) => /^(proxiableUUID|_?initialize\w*|initializer)$/.test(n.name ?? '')))) return false;
  const itself = (n: Node | undefined) => {
    const v = vars.find((x) => x.id === n?.referencedDeclaration && !x.constant);
    if (!v) return false;
    const set = v.value
      ? [v.value]
      : ctx.bases.flatMap((b) => collect(b, (x) => x.nodeType === 'Assignment' && x.leftHandSide?.referencedDeclaration === v.id)).map((a) => a.rightHandSide);
    return set.length === 1 && THIS.test(strip(ctx.nodeText(set[0])));
  };
  const differs = (n: Node, holds: boolean): boolean =>
    n.nodeType === 'UnaryOperation' && n.operator === '!'
      ? differs(n.subExpression, !holds)
      : n.nodeType === 'TupleExpression' && n.components?.length === 1
        ? differs(n.components[0], holds)
        : n.nodeType === 'BinaryOperation' &&
          n.operator === (holds ? '!=' : '==') &&
          [
            [n.leftExpression, n.rightExpression],
            [n.rightExpression, n.leftExpression],
          ].some(([a, b]) => THIS.test(strip(ctx.nodeText(a))) && itself(b));
  return scopes.some((s) => conditions(s.body, ctx.nodeText).some(({ any, holds }) => any.every((n) => differs(n, holds))));
}

/** True when what a trade returned, or a quote taken for it, is measured against something. */
function compared(s: Scope, trade: Node): boolean {
  const from = new Set<number>();
  const counts = (n: Node | undefined) => !!n && collect(n, (x) => x === trade || (x.nodeType === 'FunctionCall' && SPOT.test(calleeName(x)))).length > 0;
  for (const d of collect(s.body, (n) => n.nodeType === 'VariableDeclarationStatement'))
    if (counts(d.initialValue)) for (const v of d.declarations ?? []) if (v) from.add(v.id);
  for (const a of collect(s.body, (n) => n.nodeType === 'Assignment'))
    if (counts(a.rightHandSide)) for (const id of referencedIds(a.leftHandSide)) from.add(id);
  return collect(s.body, (n) => n.nodeType === 'BinaryOperation' && ['<', '<=', '>', '>='].includes(n.operator)).some(
    (n) => counts(n) || [...referencedIds(n)].some((id) => from.has(id) && !/^(int_const) 0/.test(typeOf(n.rightExpression))),
  );
}

/** Anyone can make it trade, and it takes whatever it gets (MooCAKE, November 2022; Dyson, June 2024). */
function noMinimum(ctx: VaultCtx, fn: Node, scopes: Scope[]): boolean {
  const tiny = (s: Scope, n: Node | undefined) => !!n && /^(0|1)$/.test(strip(resolved(ctx, s, n)));
  for (const s of scopes)
    for (const c of calls(s.body)) {
      const what = calleeName(c);
      if (!TRADES.test(what) || !outward(c) || !ctx.own(s.of)) continue;
      const args = (c.arguments ?? []) as Node[];
      const declared = ctx.byId.get(calleeOf(c)?.referencedDeclaration);
      const names = declared ? params(declared).map((p) => p.name as string) : [];
      const isMin = (n: string) => /min/i.test(n) && !/time|tick/i.test(n);
      let least = args.filter((_, i) => isMin(names[i] ?? ''));
      // Interfaces are often copied without parameter names; these have one order everywhere.
      if (!least.length && names.every((n) => !n)) {
        const i = /^swapExact(ETH|AVAX|BNB)/.test(what)
          ? 0
          : /^swapExact/.test(what)
            ? 1
            : /^exchange/.test(what)
              ? 3
              : /^(add_liquidity|remove_liquidity)/.test(what)
                ? args.length - 1
                : -1;
        least = args[i] ? [args[i]] : [];
      }
      // Uniswap's V3 router takes a struct.
      for (const a of args) {
        let made = a.nodeType === 'Identifier' ? undefined : a;
        if (a.nodeType === 'Identifier')
          for (const d of collect(s.body, (x) => x.nodeType === 'VariableDeclarationStatement' && x.declarations?.[0]?.id === a.referencedDeclaration))
            made = d.initialValue ?? undefined;
        if (made?.nodeType !== 'FunctionCall' || made.kind !== 'structConstructorCall') continue;
        const struct = ctx.byId.get(made.expression?.referencedDeclaration);
        const fields: string[] = made.names?.length ? made.names : (struct?.members ?? []).map((m: Node) => m.name);
        least = least.concat((made.arguments as Node[]).filter((_, i) => isMin(fields[i] ?? '')));
      }
      if (!least.length || !least.every((n) => tiny(s, n))) continue;
      if (compared(s, c)) continue;
      ctx.report(
        '4626-SLIPPAGE',
        c,
        s.of,
        `Anyone can call ${fn.name}(), and this trade accepts any price. Moving the pool first and back afterwards takes the difference from the vault.`,
      );
      return true;
    }
  return false;
}

/** The name of a least amount to receive: minOut, amountOutMin, _minTokenOut, min_dy. Not mintAmount. */
const isLeast = (n: string) =>
  /(^|_)min(?![tu])|Min(?![tu])/.test(n) &&
  /out|receiv|return|amount|share|asset|token|dy|lp/i.test(n) &&
  !/time|tick|deposit|price|ratio|delay|amountIn/i.test(n);

/**
 * A literal 0 where the code it calls asks for the least it may receive, and nothing on the way back looks
 * at what came in. The zero hides the question from whoever loses by it (found in the audits of Notional
 * Exponent, H-11, and LoopFi, M-04).
 */
function zeroMinimum(ctx: VaultCtx, fn: Node, scopes: Scope[]) {
  for (const s of scopes) {
    if (!ctx.own(s.of)) continue;
    for (const c of collect(s.body, (n) => n.nodeType === 'FunctionCall' && n.kind !== 'typeConversion')) {
      const d = ctx.byId.get(calleeOf(c)?.referencedDeclaration);
      const struct = c.kind === 'structConstructorCall' && d?.nodeType === 'StructDefinition';
      if (!struct && (!outward(c) || d?.nodeType !== 'FunctionDefinition' || ['view', 'pure'].includes(d.stateMutability))) continue;
      const names: string[] = struct
        ? c.names?.length
          ? c.names
          : d.members.map((m: Node) => m.name)
        : c.names?.length
          ? c.names
          : params(d!).map((p) => p.name);
      const zero = ((c.arguments ?? []) as Node[]).find((a, i) => isLeast(names[i] ?? '') && a.nodeType === 'Literal' && a.value === '0');
      if (!zero || measured(ctx, s, c, scopes)) continue;
      ctx.report(
        '4626-SLIPPAGE',
        zero,
        s.of,
        `${fn.name}() accepts whatever comes back here: ${names[c.arguments.indexOf(zero)]} is a fixed 0, and nothing checks the amount later. If this goes through a pool, the caller can be left with almost nothing.`,
      );
      return;
    }
  }
}

/** True when what came back is held against something, here or in a function this one returns to. */
function measured(ctx: VaultCtx, scope: Scope, what: Node, scopes: Scope[]): boolean {
  let at = what;
  for (let s: Scope | undefined = scope; s; ) {
    // Everything that is worked out from it, by assignment.
    const from = new Set<number>();
    const has = (n: Node | undefined | null) => !!n && (collect(n, (x) => x === at).length > 0 || [...referencedIds(n)].some((id) => from.has(id)));
    for (let size = -1; size !== from.size; ) {
      size = from.size;
      for (const d of collect(s.body, (n) => n.nodeType === 'VariableDeclarationStatement'))
        if (has(d.initialValue)) for (const v of d.declarations ?? []) if (v) from.add(v.id);
      for (const a of collect(s.body, (n) => n.nodeType === 'Assignment'))
        if (has(a.rightHandSide)) for (const id of referencedIds(a.leftHandSide)) from.add(id);
    }
    if (
      collect(s.body, (n) => n.nodeType === 'BinaryOperation' && ['<', '<=', '>', '>='].includes(n.operator)).some(
        (n) => has(n) && !/^int_const 0$/.test(typeOf(n.rightExpression)),
      )
    )
      return true;
    if (calls(s.body).some((c) => /slipp|check|enforce|require\w|min(imum)?(out|amount|received)/i.test(calleeName(c)) && (c.arguments ?? []).some(has)))
      return true;
    if (!s.from) break;
    at = s.from.call;
    s = s.from.scope;
  }
  // The amount can also be measured by the balance: `require(token.balanceOf(this) - before >= minOut)`.
  return scopes.some((s) =>
    collect(s.body, (n) => n.nodeType === 'BinaryOperation' && ['<', '<=', '>', '>='].includes(n.operator)).some((n) =>
      [n.leftExpression, n.rightExpression].some(
        (x: Node) => /min|slipp|least|expected/i.test(ctx.nodeText(x)) && !/time|minut|deposit|delay/i.test(ctx.nodeText(x)),
      ),
    ),
  );
}

/**
 * The value of a share is read from a pool's state at this very moment (Harvest, October 2020), by the
 * vault or by a contract it asks (Zunami, August 2023: three contracts away).
 */
function spotValue(ctx: VaultCtx) {
  for (const name of VALUE) {
    const fn = effective(ctx.bases, name);
    if (!fn || !isPublic(fn) || !/^uint/.test(typeOf(fn.returnParameters?.parameters?.[0]))) continue;
    const hits: Array<{ scope: Scope; call: Node }> = [];
    // What a pool does to answer is its own business.
    for (const scope of expand(fn, ctx.byId, ctx.nodeText, ctx.bases, { links: ctx.links, self: ctx.self }))
      for (const call of calls(scope.body)) if (SPOT.test(calleeName(call)) && outward(call) && !throughPool(scope)) hits.push({ scope, call });
    const here = hits.find((h) => h.scope.hops === 0 && ctx.own(h.scope.of));
    if (here) {
      ctx.report(
        '4626-SPOT',
        here.call,
        here.scope.of,
        `${fn.name}() takes ${calleeName(here.call)}() from a pool as it is right now. A large trade moves it, and with it the price of a share, for as long as one transaction needs.`,
      );
      return;
    }
    const away = hits.filter((h) => h.scope.hops > 0);
    if (!away.length) continue;
    // Shown where the vault asks; the way from there is part of the finding.
    const routes = away.map((h) => ({ ...h, steps: route(ctx, h.scope, h.call), at: leaving(h.scope) }));
    const { at, steps, call } = routes[0];
    if (!at || !ctx.own(at.scope.of)) continue;
    const others = [...new Set(routes.map((r) => r.steps.at(-1)!.contract))].slice(1);
    ctx.report(
      '4626-SPOT',
      at.call,
      at.scope.of,
      `${fn.name}() asks ${steps
        .slice(1)
        .map((x) => `${x.contract}.${x.function}()`)
        .join(
          ', which asks ',
        )}, and that takes ${calleeName(call)}() from a pool as it is right now. A large trade moves it, and with it the price of a share, for as long as one transaction needs.${others.length ? ` The same goes for ${others.slice(0, 5).join(', ')}${others.length > 5 ? ` and ${others.length - 5} more` : ''}.` : ''}`,
      undefined,
      // Several routes start with the same steps.
      [...new Map(routes.flatMap((r) => r.steps.slice(1)).map((x) => [`${x.address}${x.file}:${x.line}`, x])).values()],
    );
    return;
  }
}

const throughPool = (s: Scope): boolean => !!s.from && (SPOT.test(calleeName(s.from.call)) || throughPool(s.from.scope));
/** The call with which the vault itself leaves for another contract. */
const leaving = (s: Scope): Scope['from'] => (s.hops === 1 && s.from?.scope.hops === 0 ? s.from : s.from && leaving(s.from.scope));

/** The contracts from the vault to a call, each with the line that leads on. */
function route(ctx: VaultCtx, scope: Scope, call: Node): Step[] {
  const steps: Step[] = [];
  let [s, c]: [Scope | undefined, Node] = [scope, call];
  while (s) {
    // Inside one contract the entry point has the name others know; the line is where it goes on.
    let entry: Scope = s;
    while (entry.from && entry.from.scope.hops === entry.hops) entry = entry.from.scope;
    steps.unshift({ contract: s.bases[0]?.name ?? '', address: s.self, function: entry.of.name, ...ctx.where(c) });
    if (!entry.from) break;
    [s, c] = [entry.from.scope, entry.from.call];
  }
  return steps;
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
