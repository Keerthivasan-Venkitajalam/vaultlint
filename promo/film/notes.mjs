// The note printed in the middle of the film: what the website shows for this address.
const address = '0x3747484567119592ff6841df399cf679955a111a';
export const CHECKED = {
  address,
  title: 'Staking',
  over: 'Ethereum',
  under: 'solc 0.8.4, 875 lines',
  amount: '2',
  unit: 'findings',
  micro: address,
  inks: ['#0f4a3c', '#a5401d'],
  code: [
    [355, 'function _deposit(', 1],
    [356, '    address _caller,'],
    [357, '    address _receiver,'],
    [358, '    uint256 _assets,'],
    [359, '    uint256 _shares'],
    [360, ') internal override checkWhitelisting {'],
  ].map(([n, text, flaw]) => ({ n: String(n), text, flaw: !!flaw })),
  rule: '4626-UNPAID',
  says: ['these shares are free.'],
  lead: 56,
  type: 36,
};
export const NOTES = [CHECKED];
