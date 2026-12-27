// One contract, everything found in it: npx tsx backtest/try.ts 0x… [chain]
import { check } from './engine';

const [address, chain = '1'] = process.argv.slice(2);
check({ id: `${chain}-${address.toLowerCase()}`, name: address, address, chain: Number(chain) }).then((o) => {
  console.log(`${o.contract}  solc ${o.compiler}  ${o.files} files, ${o.lines} lines  ${o.ms} ms`, o.errors.slice(0, 1).join());
  for (const f of o.findings)
    console.log(
      `  ${f.severity.padEnd(8)} ${f.rule}  ${f.file.split('/').pop()}:${f.line}  ${f.contract}.${f.function ?? ''}\n           ${f.message}\n           > ${f.code}`,
    );
});
