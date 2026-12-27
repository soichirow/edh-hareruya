import { rename, writeFile } from 'node:fs/promises';
import { checkPrepared, complete, fileInfo, guardOutputs, markIncomplete, readJson, withWorkspace } from './local-files.mjs';
import { join } from 'node:path';
import { createLookup } from './scryfall.mjs';
import { draftRow, repairItem, validateId, validateRows, validateRepairs } from './schema.mjs';
import { jst } from './rss.mjs';

function tableRow(values, links = []) {
  const cells = values.map(v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('[', '&#91;').replaceAll(']', '&#93;').replaceAll('\\', '&#92;')
    .replaceAll('|', '&#124;').replace(/\r\n?|\n/g, '<br>'));
  return '| ' + cells.concat(links).join(' | ') + ' |';
}

function link(label, url) {
  return /^https:\/\/[^\s<>]+$/.test(url) ? '[' + label + '](' + url.replaceAll('|', '%7C').replaceAll('(', '%28').replaceAll(')', '%29') + ')' : '';
}

export async function enrich(input, out, lookup = createLookup()) {
  return withWorkspace(out, async (dir, stage) => {
    await checkPrepared(dir);
    const files = ['repairs.json', 'report.md', 'enriched.json'];
    await markIncomplete(dir, 'enrich');
    const verify = await guardOutputs(dir, files);
    const data = typeof input === 'function' ? await input() : input;
    if (data?.cards?.length) {
      validateId(data.video?.videoId);
      const meta = join(dir, 'meta.json');
      if (await fileInfo(meta) && (await readJson(meta)).videoId !== data.video.videoId) {
        throw new Error('素材と照合対象の動画IDが一致しません');
      }
    }
    const result = await buildArtifacts(data, stage, lookup);
    await verify();
    for (const file of files) await rename(join(stage, file), join(dir, file));
    await complete(dir, 'enrich');
    return { out, ...result };
  });
}

async function buildArtifacts(input, dir, lookup) {
  const { video, cards = [], repairs: changes = [] } = input;
  if (!Array.isArray(cards) || !Array.isArray(changes) || !(cards.length + changes.length)) {
    throw new Error('cards または repairs の配列が必要です');
  }
  if (cards.length && !video?.videoId) throw new Error('video に meta.json の内容を指定してください');
  const updated = jst(new Date());
  const rows = [];
  const repairs = [];
  const report = ['# オタクカード紹介　確認用', '', '照合日時（JST） ' + updated];
  for (const [label, items, draft] of [['下書き', cards, true], ['修正', changes, false]]) {
    if (!items.length) continue;
    report.push('', '## ' + label, '',
      '| 動画ID / 話数 | 順 | 出演者 | 入力名 | 照合結果（日 / 英） | CMC | 固有色 | 判定 | 確信度 | 根拠・メモ |',
      '|---|---:|---|---|---|---:|---|---|---|---|');
    const details = [];
    for (const item of items) {
      const cardNameJa = item.cardNameJa ?? (draft ? undefined : item.cardName ?? item.expectedCardName);
      const { fields, method, warnings } = await lookup({ cardNameJa, cardNameEn: item.cardNameEn });
      const source = draft ? video : item;
      const edits = item.fields ?? {};
      if (draft) {
        rows.push(draftRow(video, item, fields, updated));
      } else {
        if (edits.紹介カード !== undefined && edits.紹介カード !== cardNameJa) {
          throw new Error('紹介カードの修正名と照合する和名が一致しません');
        }
        repairs.push(repairItem(item, fields));
      }
      report.push(tableRow([
        source.videoId + ' / ' + (source.episode ?? ''), item.order, item.presenter,
        [cardNameJa, item.cardNameEn].filter(Boolean).join(' / '),
        fields['カード名 (日本語)'] + ' / ' + fields['カード名 (英語)'],
        fields.CMC, fields['Color Identity'] || '無色', [method, ...warnings].join('、'), item.confidence, item.evidence,
      ]));
      const entries = draft ? Object.entries(rows.at(-1)).slice(9, 17) : Object.entries(edits);
      const notes = entries.filter(([, value]) => !draft || value !== '')
        .map(([key, value]) => key + '＝' + (value === '' ? '（空欄に変更）' : value));
      if (!draft) {
        if (!notes.length) notes.push('R〜ACのみ');
        notes.unshift('修正前のL列＝' + repairs.at(-1).expectedCardName);
      }
      details.push(tableRow([source.videoId, item.order, notes.join('、') || 'R〜ACのみ'], [
        link('詳細', fields.Scryfall), link('画像', fields.画像URL)]));
    }
    report.push('', '| 動画ID | 順 | J〜Qの書き込み内容 | Scryfall | 画像 |', '|---|---:|---|---|---|', ...details);
  }
  if (rows.length) validateRows(rows);
  if (repairs.length) validateRepairs(repairs);
  const save = (name, data) => writeFile(join(dir, name), JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  await save('repairs.json', repairs);
  await writeFile(join(dir, 'report.md'), report.join('\n') + '\n', { mode: 0o600 });
  await save('enriched.json', { rows, repairs });
  return { rows: rows.length, repairs: repairs.length };
}
