/**
 * スプレッドシートを開いたときに自動で呼ばれる
 */
function onOpen() {
  const ui = SpreadsheetApp.getUi();

  ui.createMenu('カード管理ツール')
    .addItem('最新動画取得', 'newUpdate')
    .addItem('動画の毎日チェックを設定', 'setupDailyVideoCheck')
    .addItem('下書きを本番へ反映', 'publishDraftsFromMenu')
    .addItem('カードデータ取得', 'fetchMtgCardDataJa')
    .addToUi();
}
