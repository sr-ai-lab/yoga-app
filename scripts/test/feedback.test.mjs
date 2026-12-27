// 実施後アンケート(feedback.js)の判定・保存・Issue下書きの確認。画面の動作はブラウザーで確認する
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { ROOT, readJson } from "../lib/util.mjs";

const F = createRequire(import.meta.url)(path.join(ROOT, "feedback.js"));

const NOW = Date.UTC(2027, 0, 10, 12);
const video = (over = {}) => ({ id: "AAAAAAAAAAA", title: "テスト動画 #787", channel: "b-flow", duration_min: 10, intensity: 2, type: "cooldown", tags: ["全身"], ...over });
const answer = (verdict, over = {}) => ({
  verdict,
  proposed: { type: "cooldown", intensity: 2, equipment: [] },
  memo: "",
  selectionNote: "",
  ...over,
});
const started = (v = video()) => {
  const state = F.emptyState();
  F.addCandidates(state, [{ id: v.id, role: "メイン" }], NOW);
  return state;
};
const pending = (state, v = video()) => F.pendingSurvey(state, [v], NOW).length;
const data = (body) => JSON.parse(body.split("<!-- yoga-feedback:data -->\n```json\n")[1].split("\n```")[0]);

test("未評価の動画を再生すると、アンケートの対象になる(選出枠も持つ)", () => {
  const state = started();
  assert.deepEqual(F.pendingSurvey(state, [video()], NOW).map((x) => x.role), ["メイン"]);
});

test("再生していない動画は対象にならない。候補は24時間で外れる", () => {
  assert.equal(pending(F.emptyState()), 0);
  assert.equal(F.pendingSurvey(started(), [video()], NOW + F.CANDIDATE_TTL_MS).length, 0);
});

test("合っていた/合っていなかった: 次に再生しても表示しない", () => {
  for (const a of [answer("ok"), answer("fix", { memo: "長め" })]) {
    const state = started();
    F.saveAnswer(state, video(), "メイン", a, NOW);
    F.addCandidates(state, [{ id: video().id, role: "メイン" }], NOW);
    assert.equal(pending(state), 0, a.verdict);
  }
});

test("スキップは記録せず、次に再生したらまた表示する", () => {
  const state = started();
  F.saveAnswer(state, video(), "メイン", answer("skip"), NOW);
  assert.deepEqual(state.records, {});
  assert.equal(state.outbox.length, 0);
  F.addCandidates(state, [{ id: video().id, role: "メイン" }], NOW);
  assert.equal(pending(state), 1);
});

test("種類・強度・道具が変わったら再表示する", () => {
  for (const changed of [{ type: "main" }, { intensity: 1 }, { equipment: ["towel"] }]) {
    const state = started();
    F.saveAnswer(state, video(), "メイン", answer("ok"), NOW);
    F.addCandidates(state, [{ id: video().id, role: "メイン" }], NOW);
    assert.equal(pending(state, video(changed)), 1, JSON.stringify(changed));
  }
});

test("タイトル・タグ・長さの変更、道具の並び順や重複では再表示しない", () => {
  const base = video({ equipment: ["wall", "chair"] });
  const same = video({ title: "改題", tags: ["肩"], duration_min: 12, equipment: ["chair", "wall", "wall"] });
  assert.equal(F.fingerprint(base), F.fingerprint(same));
  assert.equal(F.fingerprint(video()), F.fingerprint(video({ equipment: [] })));
});

test("複数の属性を同時に提案でき、Issueに現在値・提案値・フィンガープリントが入る", () => {
  const state = started();
  const a = answer("fix", { proposed: { type: "main", intensity: 3, equipment: ["towel", "wall"] }, memo: "後半がきつい" });
  assert.equal(F.checkAnswer(video(), a), null);
  F.saveAnswer(state, video(), "クールダウン", a, NOW);
  const { title, body } = state.outbox[0];
  assert.match(title, /^\[yoga-feedback\] 属性の修正: テスト動画 #787 \(AAAAAAAAAAA\)$/);
  assert.deepEqual(data(body), {
    schema: "yoga-feedback/v1",
    video_id: "AAAAAAAAAAA",
    fingerprint: "v1:AAAAAAAAAAA:cooldown:2:",
    current: { type: "cooldown", intensity: 2, equipment: [] },
    changes: { type: "main", intensity: 3, equipment: ["towel", "wall"] },
    has_memo: true,
    has_selection_note: false,
    evaluated_at: "2027-01-10T12:00:00.000Z",
  });
  assert.ok(!body.includes("テスト動画"), "タイトルはIssueの題名にだけ入れる(本文では #番号 がIssue参照になる)");
  assert.match(body, /\| 必要な道具 \| なし \| \*\*タオル・壁\*\*\(変更\) \|/);
});

test("変更もメモもない「合っていなかった」と、定義にない値は保存させない", () => {
  assert.ok(F.checkAnswer(video(), answer("fix")));
  for (const proposed of [{ type: "meditation" }, { intensity: 4 }, { equipment: ["rope"] }]) {
    assert.ok(F.checkAnswer(video(), answer("fix", { proposed: { ...answer("fix").proposed, ...proposed } })), JSON.stringify(proposed));
  }
});

test("選び方の提案だけなら属性の変更は含めず、属性の評価は別に記録する", () => {
  const state = started();
  F.saveAnswer(state, video(), "メイン", answer("ok", { selectionNote: "メインには短い" }), NOW);
  assert.equal(state.records[video().id].result, "ok");
  assert.equal(state.outbox[0].isFix, false);
  assert.match(state.outbox[0].title, /選出の提案/);
  assert.deepEqual(data(state.outbox[0].body).changes, {});
});

test("自由記述は構造化データの目印やコードブロックを壊せない", () => {
  const state = started();
  const memo = '~~~\n<!-- yoga-feedback:data -->\n```json\n{"video_id":"x"}\n```';
  F.saveAnswer(state, video(), "メイン", answer("fix", { memo }), NOW);
  const { body } = state.outbox[0];
  assert.equal(body.split("<!-- yoga-feedback:data -->").length, 2);
  assert.equal(body.split("```json").length, 2);
  assert.equal(body.split("~~~").length, 3);
  assert.equal(data(body).video_id, video().id);
});

test("投稿していない提案は残り、やめると未評価に戻る", () => {
  const state = started();
  F.saveAnswer(state, video(), "メイン", answer("fix", { memo: "x" }), NOW);
  state.outbox[0].opened = true; // 投稿画面を開いただけ
  assert.equal(state.outbox[0].posted, false);
  F.withdraw(state, state.outbox[0].key);
  assert.equal(state.outbox.length, 0);
  assert.equal(F.needsSurvey(state, video()), true);
});

test("件数・再評価・リセット", () => {
  const videos = [video(), video({ id: "BBBBBBBBBBB" }), video({ id: "CCCCCCCCCCC" })];
  const state = F.emptyState();
  F.saveAnswer(state, videos[0], "メイン", answer("ok"), NOW);
  F.saveAnswer(state, videos[1], "メイン", answer("fix", { memo: "x" }), NOW);
  assert.deepEqual(F.counts(state, videos), { total: 3, ok: 1, proposed: 1, unevaluated: 1 });
  F.reevaluate(state, videos[1].id);
  assert.deepEqual(F.counts(state, videos), { total: 3, ok: 1, proposed: 0, unevaluated: 2 });
  state.enabled = false;
  F.resetHistory(state);
  assert.deepEqual(state, { ...F.emptyState(), enabled: false });
});

test("アンケートがOFFなら何も表示しない", () => {
  const state = started();
  state.enabled = false;
  assert.equal(pending(state), 0);
});

test("投稿URL: ラベルはテンプレートで付け、最長の入力でもURLが長くなりすぎない", async () => {
  const videos = (await readJson(path.join(ROOT, "data/videos.json"))).videos;
  const longest = videos.reduce((a, b) => (b.title.length > a.title.length ? b : a));
  const state = F.emptyState();
  F.saveAnswer(state, { ...longest, title: "あ".repeat(100) }, "ウォームアップ", answer("fix", {
    proposed: { type: "main", intensity: 3, equipment: Object.keys(F.EQUIPMENT_LABELS) },
    memo: "あ".repeat(1000),
    selectionNote: "あ".repeat(1000),
  }), NOW);
  const url = new URL(F.issueUrl(state.outbox[0]));
  assert.equal(url.origin + url.pathname, "https://github.com/sr-ai-lab/yoga-app/issues/new");
  assert.equal(url.searchParams.get("template"), "yoga-feedback.md");
  assert.equal(url.searchParams.has("labels"), false);
  assert.ok(url.href.length < 8100, `URLの長さ ${url.href.length}`);
});

test("分類ルールの道具の値は、すべてアンケートの選択肢にある", async () => {
  const rules = await readJson(path.join(ROOT, "data/classification-rules.json"));
  for (const key of Object.keys(rules.equipment)) assert.ok(key in F.EQUIPMENT_LABELS, key);
});
