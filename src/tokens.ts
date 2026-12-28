// Which token a call goes to, when the source says so itself, and what is known about that token.
import { collect, typeOf, type Node } from './ast';
import { params } from './scope';

/**
 * Tokens that revert when a transfer cannot be made and answer an approval with true, so that there is
 * nothing to check. Each was asked on 28 December 2026 with eth_call: a transfer by an account that holds
 * nothing, a transferFrom without an allowance, and an approve. USDT (no answer) and LDO (answers false)
 * were asked the same way and are not here.
 */
const REVERTS = new Set(
  [
    '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', // WETH
    '0x6B175474E89094C44Da98b954EedeAC495271d0F', // DAI
    '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', // USDC
    '0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84', // stETH
    '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', // wstETH
    '0xae78736Cd615f374D3085123A210448E74Fc6393', // rETH
    '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', // WBTC
    '0xdC035D45d973E3EC169d2276DDab16f1e407384F', // USDS
    '0x83F20F44975D03b1b09e64809B757c47f942BEeA', // sDAI
    '0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD', // sUSDS
    '0xf939E0A03FB07F59A73314E73794Be0E57ac1b4E', // crvUSD
    '0x0655977FEb2f289A4aB78af67BAB0d17aAb84367', // scrvUSD
    '0x40D16FC0246aD3160Ccc09B8D0D3A2cD28aE6C2f', // GHO
    '0x853d955aCEf822Db058eb8505911ED77F175b99e', // FRAX
    '0x5E8422345238F34275888049021821E8E08CAa1f', // frxETH
    '0xac3E018457B222d93114458476f3E3416Abbe38F', // sfrxETH
    '0xBe9895146f7AF43049ca1c1AE358B0541Ea49704', // cbETH
    '0x4c9EDD5852cd905f086C759E8383e09bff1E68B3', // USDe
    '0x9D39A5DE30e57443BfF2A8307A4256c8797A3497', // sUSDe
    '0x35fA164735182de50811E8e2E824cFb9B6118ac2', // eETH
    '0xCd5fE23C85820F7B72D0926FC9b05b43E359b7ee', // weETH
    '0x856c4Efb76C1D1AE02e20CEB03A2A6a08b0b8dC3', // OETH
    '0x04C154b66CB340F3Ae24111CC767e0184Ed00Cc6', // pxETH
    '0x9Ba021B0a9b958B5E75cE9f6dff97C7eE52cb3E6', // apxETH
    '0xBf5495Efe5DB9ce00f80364C8B423567e58d2110', // ezETH
    '0x5f98805A4E8be255a32880FDeC7F6728C6568bA0', // LUSD
    '0xD533a949740bb3306d119CC777fa900bA034cd52', // CRV
    '0x4e3FBD56CD56c3e72c1403e103b45Db9da5B9D2B', // CVX
    '0x4200000000000000000000000000000000000006', // WETH on Base and OP Mainnet
    '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', // WETH on Arbitrum
    '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', // WBNB
    '0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270', // WPOL
    '0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7', // WAVAX
    '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', // USDC on Base
    '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', // USDC on OP Mainnet
    '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', // USDC on Arbitrum
    '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', // USDC on Polygon
    '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', // USDC on Avalanche
  ].map((a) => a.toLowerCase()),
);

/** The contract or interface that an expression is typed as. */
export function contractOf(n: Node | undefined, byId: Map<number, Node>): Node | undefined {
  const id = /^t_contract\$.*_\$(\d+)/.exec(n?.typeDescriptions?.typeIdentifier ?? '')?.[1];
  const d = id === undefined ? undefined : byId.get(Number(id));
  return d?.nodeType === 'ContractDefinition' ? d : undefined;
}

export const basesOf = (c: Node, byId: Map<number, Node>) =>
  ((c.linearizedBaseContracts ?? []) as number[]).map((id) => byId.get(id)).filter(Boolean) as Node[];

/**
 * The address an expression always has: written out, a constant, or an immutable that a constructor sets to
 * one, also when a contract hands it to the constructor of its base.
 */
export function fixedAddress(n: Node | undefined, bases: Node[], byId: Map<number, Node>, depth = 0): string | undefined {
  while (n?.nodeType === 'FunctionCall' && n.kind === 'typeConversion') n = n.arguments?.[0];
  if (!n || depth > 6) return undefined;
  if (n.nodeType === 'Literal') return /^0x[0-9a-fA-F]{40}$/.test(n.value ?? '') ? n.value.toLowerCase() : undefined;
  const d = n.nodeType === 'Identifier' ? byId.get(n.referencedDeclaration) : undefined;
  if (d?.nodeType !== 'VariableDeclaration') return undefined;
  // (A constant can also stand outside any contract.)
  if (d.stateVariable || d.constant) {
    if (!d.constant && d.mutability !== 'immutable') return undefined;
    const set = d.value
      ? [d.value]
      : bases.flatMap((b) => collect(b, (x) => x.nodeType === 'Assignment' && x.leftHandSide?.referencedDeclaration === d.id)).map((a) => a.rightHandSide);
    return set.length === 1 ? fixedAddress(set[0], bases, byId, depth + 1) : undefined;
  }
  // A constructor's parameter: what the contract that inherits it passes on.
  const maker = byId.get(d.scope);
  if (maker?.nodeType !== 'FunctionDefinition' || maker.kind !== 'constructor') return undefined;
  const at = params(maker).findIndex((p) => p.id === d.id);
  const passed = bases.flatMap((b) => [
    ...(b.baseContracts ?? []).filter((i: Node) => i.baseName?.referencedDeclaration === maker.scope),
    ...(b.nodes as Node[])
      .filter((f) => f.kind === 'constructor')
      .flatMap((f) => (f.modifiers ?? []).filter((m: Node) => m.modifierName?.referencedDeclaration === maker.scope)),
  ]);
  const values = passed.map((p: Node) => p.arguments?.[at]).filter(Boolean);
  return values.length === 1 ? fixedAddress(values[0], bases, byId, depth + 1) : undefined;
}

/**
 * True when a failed transfer of this token cannot go unnoticed: a token from the list above, or the chain's
 * wrapped coin, which everybody copies from WETH9 (its interface has a payable `deposit()` and a `withdraw(uint256)`).
 */
export function alwaysReverts(token: Node | undefined, bases: Node[], byId: Map<number, Node>): boolean {
  const type = contractOf(token, byId);
  const has = (name: string, types: string, payable: boolean) =>
    !!type &&
    basesOf(type, byId).some((b) =>
      (b.nodes as Node[]).some(
        (f) =>
          f.nodeType === 'FunctionDefinition' &&
          f.name === name &&
          (f.stateMutability === 'payable') === payable &&
          params(f)
            .map((p) => typeOf(p))
            .join() === types,
      ),
    );
  if (has('deposit', '', true) && has('withdraw', 'uint256', false)) return true;
  const address = fixedAddress(token, bases, byId);
  return !!address && REVERTS.has(address);
}
