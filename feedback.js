// 実施後アンケート: 評価の履歴管理・GitHub Issueの下書き作成・画面(docs/DESIGN.md §12)
// app.js より先に読み込む。画面部分は app.js の el() を使う。動画の選出ロジックには関与しない。
(function (root) {
  "use strict";

  const REPO_URL = "https://github.com/sr-ai-lab/yoga-app";
  const ISSUE_TEMPLATE = "yoga-feedback.md";
  const SCHEMA = "yoga-feedback/v1";
  const STORAGE_KEY = "bflow.feedback";
  const CANDIDATE_TTL_MS = 24 * 60 * 60 * 1000; // 再生したが評価しなかった動画を、評価の候補に残す時間
  const MEMO_MAX = 300;
  const SELECTION_MAX = 200;

  const TYPE_LABELS = { warmup: "ウォームアップ", main: "メイン", cooldown: "クールダウン", meditation: "瞑想" };
  const EDITABLE_TYPES = ["warmup", "main", "cooldown"];
  const INTENSITIES = [1, 2, 3];
  // 道具の値と表示名。data/classification-rules.json の equipment の値はすべてここに含める(テストで確認)
  const EQUIPMENT_LABELS = { wall: "壁", chair: "椅子", block: "ヨガブロック", strap: "ベルト", towel: "タオル" };

  // ---------- 評価対象の属性とフィンガープリント ----------

  const normalizeEquipment = (list) => [...new Set(list || [])].sort();
  const attributesOf = (video) => ({ type: video.type, intensity: video.intensity, equipment: normalizeEquipment(video.equipment) });

  // 評価対象は 種類・強度・道具 だけ。タイトルやタグの変更、道具の並び順では変わらない
  function fingerprint(video) {
    const a = attributesOf(video);
    return `v1:${video.id}:${a.type}:${a.intensity}:${a.equipment.join(",")}`;
  }

  const emptyState = () => ({ v: 1, enabled: true, records: {}, outbox: [], candidates: [] });

  function needsSurvey(state, video) {
    const record = state.records[video.id];
    return !record || record.fp !== fingerprint(video);
  }

  // 再生を開始した動画を評価の候補に加える。items: [{ id, role }]
  function addCandidates(state, items, now) {
    const ids = new Set(items.map((x) => x.id));
    const kept = state.candidates.filter((c) => !ids.has(c.id) && now - c.at < CANDIDATE_TTL_MS);
    state.candidates = [...kept, ...items.map((x) => ({ id: x.id, role: x.role, at: now }))];
  }

  // 今アンケートを出す動画。[{ video, role }]
  function pendingSurvey(state, videos, now) {
    if (!state.enabled) return [];
    const byId = new Map(videos.map((v) => [v.id, v]));
    return state.candidates
      .filter((c) => now - c.at < CANDIDATE_TTL_MS && byId.has(c.id) && needsSurvey(state, byId.get(c.id)))
      .map((c) => ({ video: byId.get(c.id), role: c.role }));
  }

  function changedFields(video, proposed) {
    const current = attributesOf(video);
    const next = { ...current, ...proposed, equipment: normalizeEquipment(proposed?.equipment ?? current.equipment) };
    const changes = {};
    if (next.type !== current.type) changes.type = next.type;
    if (next.intensity !== current.intensity) changes.intensity = next.intensity;
    if (next.equipment.join() !== current.equipment.join()) changes.equipment = next.equipment;
    return changes;
  }

  // ---------- GitHub Issue の下書き ----------

  // 自由記述は1つのコードブロックに閉じ込める(@通知・#参照を起こさず、構造化データの目印も偽装できないようにする)
  const sanitizeText = (text, max) =>
    String(text || "")
      .replace(/<!--|-->|~{3,}|`{3,}/g, "")
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
      .trim()
      .slice(0, max);
  const inline = (text) => `\`${String(text).replace(/`/g, "'")}\``;
  const equipmentText = (list) => (list.length ? list.map((x) => EQUIPMENT_LABELS[x] || x).join("・") : "なし");

  function buildIssue({ video, role, changes, memo, selectionNote, evaluatedAt, isFix }) {
    const current = attributesOf(video);
    const rows = [
      ["種類", "type", (v) => TYPE_LABELS[v] || v],
      ["強度", "intensity", String],
      ["必要な道具", "equipment", equipmentText],
    ];
    const kind = isFix ? "属性の修正" : "選出の提案";
    const lines = [
      "公開Issueです。体調などは書かないでください。",
      "",
      `- 動画ID: ${inline(video.id)}`,
      `- 今回の選出枠: ${role}`,
      `- 評価日時: ${evaluatedAt}`,
      `- 評価前の属性フィンガープリント: ${inline(fingerprint(video))}`,
      "",
      "## 属性",
      "",
      "| 項目 | 現在 | 提案 |",
      "|---|---|---|",
      ...rows.map(([label, key, show]) => `| ${label} | ${show(current[key])} | ${key in changes ? `**${show(changes[key])}**(変更)` : "変更なし"} |`),
    ];
    if (memo) lines.push("", "## 改善メモ(自由記述・自動修正の対象外)", "", "~~~", memo, "~~~");
    if (selectionNote) lines.push("", "## 選出の仕方についての提案(自動修正の対象外)", "", "~~~", selectionNote, "~~~");
    const data = {
      schema: SCHEMA,
      video_id: video.id,
      fingerprint: fingerprint(video),
      current,
      changes,
      has_memo: Boolean(memo),
      has_selection_note: Boolean(selectionNote),
      evaluated_at: evaluatedAt,
    };
    lines.push("", "<!-- yoga-feedback:data -->", "```json", JSON.stringify(data), "```", "");
    return { title: `[yoga-feedback] ${kind}: ${video.title} (${video.id})`, body: lines.join("\n") };
  }

  // ラベルはIssueテンプレート側で付ける(labels= は権限のない利用者には404になるため使わない)
  function issueUrl(issue) {
    const q = new URLSearchParams({ template: ISSUE_TEMPLATE, title: issue.title, body: issue.body });
    return `${REPO_URL}/issues/new?${q}`;
  }

  // ---------- 評価の保存 ----------

  // answer: { verdict: "ok"|"fix"|"skip", proposed, memo, selectionNote }
  // 戻り値: エラー文(保存しない) / null
  function checkAnswer(video, answer) {
    if (answer.verdict !== "fix") return null;
    const changes = changedFields(video, answer.proposed);
    if (Object.keys(changes).length === 0 && !sanitizeText(answer.memo, MEMO_MAX)) return "直したい項目を変えるか、改善メモを書いてください。";
    if (changes.type && !EDITABLE_TYPES.includes(changes.type)) return "種類の値が不正です。";
    if (changes.intensity && !INTENSITIES.includes(changes.intensity)) return "強度の値が不正です。";
    if (changes.equipment && changes.equipment.some((x) => !(x in EQUIPMENT_LABELS) && !(video.equipment || []).includes(x))) return "道具の値が不正です。";
    return null;
  }

  function saveAnswer(state, video, role, answer, now) {
    const fp = fingerprint(video);
    const isFix = answer.verdict === "fix";
    const selectionNote = sanitizeText(answer.selectionNote, SELECTION_MAX);
    // スキップは未評価のまま(記録しない)
    if (answer.verdict !== "skip") state.records[video.id] = { fp, result: isFix ? "fix" : "ok" };
    if (isFix || selectionNote) {
      const key = `${video.id}:${now}`;
      const issue = buildIssue({
        video,
        role,
        changes: isFix ? changedFields(video, answer.proposed) : {},
        memo: isFix ? sanitizeText(answer.memo, MEMO_MAX) : "",
        selectionNote,
        evaluatedAt: new Date(now).toISOString(),
        isFix,
      });
      state.outbox.push({ key, videoId: video.id, videoTitle: video.title, fp, isFix, ...issue, opened: false, posted: false });
    }
    state.candidates = state.candidates.filter((c) => c.id !== video.id);
  }

  // 投稿をやめる: 修正提案を消し、その動画を未評価に戻す
  function withdraw(state, key) {
    const entry = state.outbox.find((x) => x.key === key);
    if (!entry) return;
    state.outbox = state.outbox.filter((x) => x !== entry);
    if (entry.isFix && state.records[entry.videoId]?.fp === entry.fp) delete state.records[entry.videoId];
  }

  function reevaluate(state, videoId) {
    delete state.records[videoId];
    state.outbox = state.outbox.filter((x) => x.videoId !== videoId);
  }

  function resetHistory(state) {
    Object.assign(state, emptyState(), { enabled: state.enabled });
  }

  function counts(state, videos) {
    let ok = 0;
    let proposed = 0;
    for (const video of videos) {
      if (needsSurvey(state, video)) continue;
      if (state.records[video.id].result === "fix") proposed++;
      else ok++;
    }
    return { total: videos.length, ok, proposed, unevaluated: videos.length - ok - proposed };
  }

  const core = {
    EQUIPMENT_LABELS, TYPE_LABELS, MEMO_MAX, SELECTION_MAX, CANDIDATE_TTL_MS,
    emptyState, fingerprint, needsSurvey, addCandidates, pendingSurvey, changedFields,
    buildIssue, issueUrl, checkAnswer, saveAnswer, withdraw, reevaluate, resetHistory, counts,
  };
  if (typeof module !== "undefined") module.exports = core;
  if (typeof document === "undefined") return;

  // ---------- 保存(localStorageが使えない場合は、開いている間だけ記憶する) ----------

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (saved?.v === 1) return { ...emptyState(), ...saved };
    } catch {
      // 読めない場合は空から始める
    }
    return emptyState();
  }

  let state = load();
  let videos = [];
  let dialog = null;
  let page = null; // 開いている画面: "survey" | "outbox" | "settings"

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // 保存できなくても機能は継続する
    }
  }

  // ---------- 画面 ----------

  const unposted = () => state.outbox.filter((x) => !x.posted);

  function renderBanners() {
    const pending = pendingSurvey(state, videos, Date.now());
    const waiting = unposted();
    for (const node of document.querySelectorAll("[data-feedback-banner]")) {
      node.replaceChildren(
        ...[
          pending.length > 0 && el("button", { type: "button", class: "fb-finish", text: "ヨガ終了・評価する", onclick: () => open("survey") }),
          waiting.length > 0 && el("button", { type: "button", class: "fb-link", text: `投稿していない提案が${waiting.length}件あります`, onclick: () => open("outbox") }),
        ].filter(Boolean)
      );
    }
  }

  function open(name) {
    page = name;
    render();
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }

  function header(title) {
    return el("div", { class: "fb-head" }, el("h2", { text: title }), el("button", { type: "button", class: "fb-link", text: "閉じる", onclick: () => dialog.close() }));
  }

  function choice(type, name, value, label, checked, onchange) {
    return el("label", { class: "fb-choice" }, el("input", { type, name, value, checked, onchange }), el("span", { text: label }));
  }

  // 1動画分の入力欄。値は answer に直接書く
  function surveyCard({ video, role }, index, answer) {
    const current = attributesOf(video);
    const fix = el("div", { class: "fb-fix", hidden: true });
    const selection = el("div", { hidden: true });
    const group = (label, ...children) => el("fieldset", {}, el("legend", { text: label }), el("div", { class: "fb-choices" }, ...children));
    const equipmentKeys = [...new Set([...Object.keys(EQUIPMENT_LABELS), ...current.equipment])];

    fix.append(
      group("種類", ...EDITABLE_TYPES.map((t) => choice("radio", `type${index}`, t, TYPE_LABELS[t], t === current.type, () => (answer.proposed.type = t)))),
      group("強度", ...INTENSITIES.map((n) => choice("radio", `intensity${index}`, n, String(n), n === current.intensity, () => (answer.proposed.intensity = n)))),
      group(
        "必要な道具(何も選ばない=なし)",
        ...equipmentKeys.map((key) =>
          choice("checkbox", `equipment${index}`, key, EQUIPMENT_LABELS[key] || key, current.equipment.includes(key), (e) => {
            const rest = answer.proposed.equipment.filter((x) => x !== key);
            answer.proposed.equipment = e.target.checked ? [...rest, key] : rest;
          })
        )
      ),
      el("label", { class: "fb-memo" }, "改善メモ(任意)", el("textarea", { rows: 3, maxlength: MEMO_MAX, oninput: (e) => (answer.memo = e.target.value) }))
    );
    selection.append(
      el("label", { class: "fb-memo" }, "選び方で気になった点", el("textarea", { rows: 2, maxlength: SELECTION_MAX, oninput: (e) => (answer.selectionNote = e.target.value) }))
    );

    const verdict = (value, label) =>
      choice("radio", `verdict${index}`, value, label, value === "skip", () => {
        answer.verdict = value;
        fix.hidden = value !== "fix";
      });

    return el(
      "section",
      { class: "fb-card" },
      el("p", { class: "fb-title", text: video.title }),
      el(
        "dl",
        { class: "fb-attrs" },
        ...[
          ["今回の選出枠", role],
          ["登録されている種類", TYPE_LABELS[current.type] || current.type],
          ["強度", String(current.intensity)],
          ["必要な道具", equipmentText(current.equipment)],
        ].flatMap(([k, v]) => [el("dt", { text: k }), el("dd", { text: v })])
      ),
      el("p", { class: "fb-question", text: "この動画の属性は適切でしたか?" }),
      el("div", { class: "fb-choices" }, verdict("ok", "合っていた"), verdict("fix", "合っていなかった"), verdict("skip", "スキップ")),
      fix,
      el(
        "label",
        { class: "fb-check" },
        el("input", {
          type: "checkbox",
          onchange: (e) => {
            selection.hidden = !e.target.checked;
            answer.useSelectionNote = e.target.checked;
          },
        }),
        "属性ではなく、選び方について提案する"
      ),
      selection,
      el("p", { class: "fb-error", role: "alert", hidden: true })
    );
  }

  function surveyPage() {
    const items = pendingSurvey(state, videos, Date.now());
    const answers = items.map(({ video }) => ({ verdict: "skip", proposed: attributesOf(video), memo: "", selectionNote: "", useSelectionNote: false }));
    const cards = items.map((item, i) => surveyCard(item, i, answers[i]));

    function submit() {
      let failed = null;
      items.forEach(({ video }, i) => {
        const error = checkAnswer(video, answers[i]);
        const node = cards[i].querySelector(".fb-error");
        node.textContent = error || "";
        node.hidden = !error;
        if (error) failed ||= node;
      });
      if (failed) return failed.scrollIntoView({ block: "center" });
      const now = Date.now();
      const before = state.outbox.length;
      items.forEach(({ video, role }, i) => {
        const a = answers[i];
        saveAnswer(state, video, role, { ...a, selectionNote: a.useSelectionNote ? a.selectionNote : "" }, now);
      });
      state.candidates = [];
      save();
      renderBanners();
      if (state.outbox.length > before) open("outbox");
      else dialog.close();
    }

    return [
      header("今日のヨガはどうでしたか?"),
      el("p", { class: "fb-note", text: "実施していない動画は「スキップ」のままにしてください。次に再生したときにまた表示します。" }),
      el("p", { class: "fb-note", text: "メモは公開のIssueに載ります。体調などの個人的な情報は書かないでください。" }),
      ...cards,
      el("button", { type: "button", class: "cta", text: "評価を保存", onclick: submit }),
    ];
  }

  function outboxPage() {
    const update = (fn) => () => {
      fn();
      save();
      renderBanners();
      render();
    };
    const card = (entry) =>
      el(
        "section",
        { class: "fb-card" },
        el("p", { class: "fb-title", text: entry.videoTitle }),
        el("p", { class: "fb-note", text: `${entry.isFix ? "属性の修正" : "選び方の提案"} ・ ${entry.posted ? "投稿済み" : entry.opened ? "投稿を確認できていません" : "未投稿"}` }),
        el("a", {
          class: "fb-finish",
          href: issueUrl(entry),
          target: "_blank",
          rel: "noopener",
          text: entry.opened ? "GitHubの投稿画面をもう一度開く" : "GitHubの投稿画面を開く",
          onclick: () => {
            entry.opened = true;
            save();
            setTimeout(render, 300); // リンクを開く処理が終わってから描き直す
          },
        }),
        el(
          "div",
          { class: "fb-choices" },
          entry.opened && !entry.posted && el("button", { type: "button", class: "fb-button", text: "投稿した", onclick: update(() => (entry.posted = true)) }),
          entry.posted && el("button", { type: "button", class: "fb-button", text: "未投稿に戻す", onclick: update(() => (entry.posted = false)) }),
          !entry.posted && el("button", { type: "button", class: "fb-link", text: "投稿をやめる", onclick: update(() => withdraw(state, entry.key)) })
        )
      );
    const list = [...unposted(), ...state.outbox.filter((x) => x.posted)];
    return [
      header("改善の提案"),
      el("p", { class: "fb-note", text: "内容を確認してGitHubで投稿し、戻ったら「投稿した」を押してください。投稿画面を開いただけでは投稿されません。" }),
      ...(list.length ? list.map(card) : [el("p", { class: "fb-note", text: "提案はありません。" })]),
    ];
  }

  function settingsPage() {
    const c = counts(state, videos);
    const evaluated = videos.filter((v) => !needsSurvey(state, v));
    const refresh = () => {
      save();
      renderBanners();
      render();
    };
    return [
      header("アンケートの設定"),
      el(
        "label",
        { class: "fb-check" },
        el("input", {
          type: "checkbox",
          checked: state.enabled,
          onchange: (e) => {
            state.enabled = e.target.checked;
            if (!state.enabled) state.candidates = [];
            refresh();
          },
        }),
        "実施後アンケートを使う"
      ),
      el(
        "dl",
        { class: "fb-attrs" },
        ...[
          ["登録済み動画", c.total],
          ["評価済み(修正なし)", c.ok],
          ["修正提案中", c.proposed],
          ["未評価", c.unevaluated],
        ].flatMap(([k, v]) => [el("dt", { text: k }), el("dd", { text: `${v}本` })])
      ),
      state.outbox.length > 0 && el("button", { type: "button", class: "fb-button", text: `改善の提案を見る(${state.outbox.length}件)`, onclick: () => open("outbox") }),
      el(
        "details",
        {},
        el("summary", { text: `評価済みの動画を再評価する(${evaluated.length}本)` }),
        ...evaluated.map((v) =>
          el(
            "div",
            { class: "fb-row" },
            el("span", { text: v.title }),
            el("button", {
              type: "button",
              class: "fb-button",
              text: "再評価",
              onclick: () => {
                reevaluate(state, v.id);
                refresh();
              },
            })
          )
        )
      ),
      el("p", { class: "fb-note", text: "再評価にした動画は、次に再生して「ヨガ終了・評価する」を押すと表示されます。" }),
      el("button", {
        type: "button",
        class: "fb-button",
        text: "評価履歴をリセット",
        onclick: () => {
          if (!confirm("評価履歴と、未投稿を含む改善の提案をすべて消します。元に戻せません。よろしいですか?")) return;
          resetHistory(state);
          refresh();
        },
      }),
      el("p", { class: "fb-note", text: "履歴はこの端末のこのブラウザーにだけ保存されます。" }),
    ];
  }

  function render() {
    if (!dialog || !page) return;
    const pages = { survey: surveyPage, outbox: outboxPage, settings: settingsPage };
    dialog.replaceChildren(el("div", { class: "fb-body" }, ...pages[page]().filter(Boolean)));
  }

  root.YogaFeedback = {
    init(list) {
      videos = list;
      // 属性が変わった動画の、投稿済みの提案は役目を終えたので消す
      const current = new Set(videos.map(fingerprint));
      state.outbox = state.outbox.filter((x) => !x.posted || current.has(x.fp));
      save();
      dialog = document.getElementById("feedback-dialog");
      dialog.addEventListener("close", () => {
        page = null;
        dialog.replaceChildren();
        renderBanners();
      });
      document.getElementById("feedback-settings-button").addEventListener("click", () => open("settings"));
      // 日をまたいで戻ってきた場合などに表示を更新する(入力中の画面は描き直さない)
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) renderBanners();
      });
      renderBanners();
    },
    // app.js から呼ぶ: 再生を開始した動画(items: [{ id, role }])
    started(items) {
      if (!state.enabled) return;
      addCandidates(state, items, Date.now());
      save();
      renderBanners();
    },
  };
})(typeof window !== "undefined" ? window : globalThis);
