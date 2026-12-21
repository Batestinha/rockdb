// Run from the repository root. Additional arguments are built asset directories.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ant = /@ant-design\/|\bantd\b|(?:^|[\s."'`])ant-[a-z]|--ant-|\banticon\b/i;
const oldApi = /\b(?:ConfigProvider|Form\.Item|App\.useApp|Typography\.(?:Title|Text|Link|Paragraph)|Input\.(?:TextArea|Search|Password)|List\.Item|confirmLoading|okButtonProps|cancelButtonProps|destroyOnHidden|valuePropName|validateFields|showSizeChanger)\b/;
const lock = JSON.parse(readFileSync('package-lock.json','utf8'));
const packages = Object.keys(lock.packages);
for (const name of packages) {
  if (/(?:^|\/)node_modules\/(?:antd$|@ant-design\/|@rc-component\/|rc-)/.test(name)) {
    throw new Error('Retired UI dependency in lockfile ' + name);
  }
}
function inspect(file, built) {
  const text = readFileSync(file, 'utf8');
  const match = ant.exec(text) || (!built && oldApi.exec(text));
  if (match) throw new Error(file + ' contains retired UI syntax ' + match[0]);
}
function walk(root, built = false) {
  for (const entry of readdirSync(root, {withFileTypes:true})) {
    const file = join(root,entry.name);
    if (entry.isDirectory() && !['node_modules','.git','dist','coverage'].includes(entry.name)) walk(file,built);
    if (entry.isFile() && /\.(?:[cm]?[jt]sx?|css|less|scss|html)$/.test(file)) inspect(file,built);
  }
}
for (const root of ['apps/catalog-web','apps/rockdev-web','packages/web-ui','packages/ui','src','test/browser']) {
  if (existsSync(root)) walk(root);
}
for (const file of ['package.json', ...packages.filter(p=>p && !p.includes('node_modules')).map(p=>join(p,'package.json'))]) {
  if (existsSync(file)) inspect(file,false);
}
for (const output of process.argv.slice(2)) walk(output,true);
console.log('UI dependency and component checks passed');
