# 未対応の不具合と今後の対応事項

## 保留動画の確認: 道具をすべて外しても道具が残る(2026-12-28 記録)

- 対象: 保留動画の確認機能(`scripts/lib/review.mjs` の `decisionToOverride`。`feature/held-video-review` ブランチ)
- 現象: 確認ページで、自動分類が付けた道具をすべて外して「採用」しても、採用後の動画に道具が残る
- 原因: 道具が空のとき `overrides.json` に `equipment` を書かないため、`catalog.mjs` が自動分類の値(`o.equipment ?? auto.equipment`)を使う
- 影響しうる動画: `DhllBCkhzS8`(自動分類の道具が block, strap。現在は保留)
- 直し方の案: 空でも `"equipment": []` を明記する

## 今後の対応: タオルの自動分類ルール(2026-12-28 記録)

- 内容: `data/classification-rules.json` の `equipment` に `"towel": "タオル"` を追加し、`version` を上げる。アンケートの選択肢には追加済み
- 影響(2026-12-28 時点): `sOx-fnmxIck` と `z52LkcTgiOw` の2本に道具 `towel` が付く。強度・種別・タグは変わらない。「道具を使わない」ではこの2本が出なくなる
- 反映の手順: `node scripts/catalog-sync.mjs --reclassify` で差分を確認し、承認を得てから `--apply`

## 今後の対応: コース構成の評価(2026-12-28 記録・未実装)

- 要望: 動画の属性の評価とは分けて、コースの構成や動画の組み合わせについて提案できるようにする
- 現状: すべての動画が評価済みだと「ヨガ終了・評価する」ボタンが出ず、提案できない。「選び方について提案する」欄は、アンケートに出ている動画1本ごとのもの
