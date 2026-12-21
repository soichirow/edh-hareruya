import process from 'node:process';
import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { check } from './rss.mjs';
import { prepare } from './media.mjs';
import { enrich } from './enrich.mjs';
import { send } from './gas-client.mjs';

const flag = { type: 'boolean' };
const value = { type: 'string' };
const commands = {
  check: { options: { json: flag } },
  prepare: { input: true, options: { out: value, timestamps: value, 'skip-video': flag } },
  enrich: { input: true, options: { out: value } },
  'push-draft': { input: true, options: { 'dry-run': flag } },
  'publish-draft': { options: { 'video-id': value, all: flag, 'expected-keys': value, confirm: flag, 'dry-run': flag } },
  'repair-cards': { input: true, options: { confirm: flag, 'dry-run': flag } },
};

export async function main([command, ...args]) {
  if (!Object.hasOwn(commands, command)) throw new Error('コマンドを指定してください ' + Object.keys(commands).join(', '));
  const { options, input } = commands[command];
  const { values, positionals, tokens } = parseArgs({ args, options, allowPositionals: true, tokens: true });
  if (positionals.length !== (input ? 1 : 0)) throw new Error(command + ' の引数の数が不正です');
  if (tokens.filter(t => t.kind === 'option').length !== Object.keys(values).length) throw new Error('オプションが重複しています');
  if (options.out && !values.out?.trim()) throw new Error('--out が必要です');
  if (command === 'check') return check();
  if (command === 'prepare') return prepare(positionals[0], values.out, {
    timestamps: values.timestamps, skipVideo: values['skip-video'],
  });
  const data = input ? JSON.parse(await readFile(positionals[0], 'utf8')) : {};
  if (command === 'enrich') return enrich(data, values.out);
  return send(command, data, {
    dryRun: values['dry-run'], confirm: values.confirm,
    videoId: values['video-id'], all: values.all,
    expectedKeys: values['expected-keys']?.split(',').map(key => key.trim()),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await main(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
