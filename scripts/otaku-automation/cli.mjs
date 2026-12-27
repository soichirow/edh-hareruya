import process from 'node:process';
import { parseArgs } from 'node:util';
import { readArtifact, readJson } from './local-files.mjs';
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
  let parsed;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true, tokens: true });
  } catch {
    throw new Error('オプション名と値を確認してください。認証情報は引数に指定できません');
  }
  const { values, positionals, tokens } = parsed;
  if (positionals.length !== (input ? 1 : 0)) throw new Error(command + ' の引数の数が不正です');
  if (tokens.filter(t => t.kind === 'option').length !== Object.keys(values).length) throw new Error('オプションが重複しています');
  if (options.out && !values.out?.trim()) throw new Error('--out が必要です');
  if (command === 'check') return check();
  if (command === 'prepare') return prepare(positionals[0], values.out, {
    timestamps: values.timestamps, skipVideo: values['skip-video'],
  });
  if (command === 'enrich') return enrich(() => readJson(positionals[0]), values.out);
  const data = input ? await readArtifact(positionals[0]) : {};
  return send(command, data, {
    dryRun: values['dry-run'], confirm: values.confirm,
    videoId: values['video-id'], all: values.all,
    expectedKeys: values['expected-keys']?.split(',').map(key => key.trim()),
  });
}

export async function runCli(args, output = console) {
  const secret = process.env.OTAKU_GAS_TOKEN;
  try {
    if (secret && args.some(arg => arg.includes(secret))) throw new Error('認証情報は引数に指定できません');
    const json = JSON.stringify(await main(args), null, 2);
    if (secret && json.includes(JSON.stringify(secret).slice(1, -1))) throw new Error('認証情報と一致する出力を停止しました');
    output.log(json);
    return 0;
  } catch (error) {
    // Never forward OS paths, argument text, API bodies or secrets to stderr.
    const message = error instanceof Error && !error.code && error.constructor === Error
      ? error.message : '処理に失敗しました。入力と作業先を確認してください';
    output.error(secret ? message.replaceAll(secret, '[非表示]') : message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runCli(process.argv.slice(2));
}
