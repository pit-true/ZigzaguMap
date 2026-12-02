import { affectedMaps } from "@zigzagumap/core";
import { openedUrls } from "../../util/externalLinks";
import { jsHeapBytes } from "../../util/jsHeap";
import type { App } from "../App";
import { TAB_ORDER, type TabId } from "../EditorState";
import { timings } from "../timings";
import { listDialogs } from "./dialogs";
import { elementInfo, findField } from "./ui";
import { int, settle, str, type AutomationRequest, type CommandTable } from "./registry";

/**
 * ROM・マップ・タブ・コマンド・履歴・出力・キー・状態（`open` / `selectMap` / `tab` / `command` / `undo` / `redo` / `export` /
 * `selectBlock` / `action` / `key` / `cells` / `state` / `setting`）。
 */

function requireSession(app: App): NonNullable<App["state"]["session"]> {
  const s = app.state.session;
  if (!s) throw new Error("ROM が開かれていません");
  return s;
}

/** JavaScript のヒープの使用量（MB。WebView2 の performance.memory。メモリの計測用）。 */
function jsHeap(): { used: number; total: number } | null {
  const m = jsHeapBytes();
  return m ? { used: Math.round(m.used / 10485.76) / 100, total: Math.round(m.total / 10485.76) / 100 } : null;
}

/** `state` の返事。 */
export function describeState(app: App): unknown {
  const s = app.state;
  const session = s.session;
  return {
    rom: session?.romPath ?? null,
    project: session?.projectDir ?? null,
    map: s.map ? { bank: s.map.id.bank, map: s.map.id.map, name: s.map.doc.mapNameText(), width: s.map.doc.width, height: s.map.doc.height, primaryTileset: s.map.doc.primaryTileset >>> 0, secondaryTileset: s.map.doc.secondaryTileset >>> 0 } : null,
    tab: s.tab,
    selection: s.selection,
    movement: s.movement,
    dirty: [...s.dirty].sort(),
    canUndo: session?.bus.canUndo ?? false,
    canRedo: session?.bus.canRedo ?? false,
    history: session?.bus.history().length ?? 0,
    status: s.status,
    dialogs: listDialogs(),
    settings: s.settings.data,
    profile: app.profileDir,
    title: document.title,
    /** 今フォーカスのある部品（本文なら null。#573）。 */
    focus: elementInfo(document.activeElement),
    timings: timings.toJson(),
    jsHeap: jsHeap(),
    /** 開こうとした外部の URL（新しい順。自動操作中はブラウザを開かない）。 */
    openedUrls,
  };
}

async function command(app: App, req: AutomationRequest): Promise<unknown> {
  const session = requireSession(app);
  const record = { name: str(req, "name"), args: (req["args"] ?? {}) as Record<string, unknown> };
  const bank = record.args["bank"];
  const map = record.args["map"];
  if (typeof bank === "number" && typeof map === "number") await session.openMap({ bank, map });
  // 2 枚以上のマップにまたがる操作（group・targets）は、ほかのマップも読み込んでおく
  for (const id of affectedMaps(record)) if (!session.isLoaded(id)) await session.project.load(id);
  session.bus.execute(session.registry.create(record));
  return null;
}

function key(_app: App, req: AutomationRequest): { target: Record<string, unknown> | null; prevented: boolean } {
  // キー操作をまねる（メニューの確認用）。押して離すまでを送る。
  const init = { key: str(req, "key"), ctrlKey: req["ctrl"] === true, metaKey: req["meta"] === true, altKey: req["alt"] === true, shiftKey: req["shift"] === true, bubbles: true, cancelable: true };
  const target = typeof req["id"] === "string" ? findField(req["id"]) : (document.activeElement ?? document.body);
  // `type` に `down` / `up` を付けると押すだけ・離すだけを送る（Ctrl を押している間の表示の確認。#238）
  const type = req["type"];
  // 返事: 送った先の部品（本文なら null）と、keydown が取り消されたか（ショートカットなどが受けたか。#573）
  const sentTo = elementInfo(target);
  let prevented = false;
  if (type !== "up") prevented = !target.dispatchEvent(new KeyboardEvent("keydown", init));
  if (type !== "down") target.dispatchEvent(new KeyboardEvent("keyup", init));
  return { target: sentTo, prevented };
}

export const coreCommands: CommandTable = {
  open: async (app, req) => {
    // ダイアログを出さない。開けない・未出力（未保存）の変更があるときはエラーで返す（#380）。
    // `ask: true` なら画面からと同じく聞く（確認のダイアログのテスト用。答えるまで返事は返らない）
    await app.opener.openSession(str(req, "rom"), typeof req["project"] === "string" ? req["project"] : null, { quiet: req["ask"] !== true });
    return describeState(app);
  },
  openFolder: async (app, req) => {
    // CFRU-JP のフォルダを開く（#540）。ファイル > CFRU-JP のフォルダを開く… と同じ動きを、ダイアログを出さずに行う。
    // ベース ROM が 1 つに決まらない・無いときはエラー（`rom` で渡せばそれを使う）
    await app.opener.openCfruFolder(str(req, "folder"), { quiet: req["ask"] !== true, ...(typeof req["rom"] === "string" ? { rom: req["rom"] } : {}) });
    return describeState(app);
  },
  selectMap: async (app, req) => {
    const id = { bank: int(req, "bank"), map: int(req, "map") };
    if (!app.state.session?.catalog.has(id)) throw new Error(`マップ ${id.bank}.${id.map} はありません`);
    await app.openMap(id);
    return { switchMs: timings.lastMapSwitchMs };
  },
  tab: (app, req) => {
    const name = str(req, "name") as TabId;
    if (!TAB_ORDER.includes(name)) throw new Error(`タブの名前が違います: ${name}`);
    app.state.setTab(name);
    return null;
  },
  command,
  // 隣のマップの読み込みを待っている描画があれば、それが済んでから（#574）
  // 待つ間に ROM を開き直したら、新しい履歴は動かさない
  undo: (app) => {
    const session = requireSession(app);
    return app.extras.afterPainting(() => app.state.session === session && session.bus.undo());
  },
  redo: (app) => {
    const session = requireSession(app);
    return app.extras.afterPainting(() => app.state.session === session && session.bus.redo());
  },
  export: async (app, req) => {
    const dir = typeof req["dir"] === "string" ? req["dir"] : undefined;
    const session = requireSession(app);
    if (dir === undefined && !session.projectDir) throw new Error("出力先 dir を指定してください");
    const result = await session.export(dir);
    app.changes.checkDirty(true);
    return result;
  },
  selectBlock: (app, req) => {
    const blocks = Array.isArray(req["blocks"]) ? (req["blocks"] as number[]) : [int(req, "block")];
    const width = typeof req["width"] === "number" ? req["width"] : 1;
    // 移動許可（`movements`。マップから拾った複数選択と同じ形。Phase3 #225）
    const movements = Array.isArray(req["movements"]) ? (req["movements"] as number[]) : undefined;
    app.state.select({ width, height: Math.ceil(blocks.length / width), blocks, ...(movements ? { movements } : {}) });
    return null;
  },
  action: async (app, req) => {
    app.actions.run(str(req, "id"));
    await settle();
    return { status: app.state.status, dialogs: listDialogs() };
  },
  key,
  cells: async (app, req) => {
    // 隣のマップへ書く操作は、読み込んでから実行するので、それを待つ（Phase3 #234）
    await app.extras.settlePainting();
    // `bank`・`map` を付けると、そのマップ（編集中のものか、読み取り専用で読んだもの）の配置
    if (typeof req["bank"] === "number" && typeof req["map"] === "number") {
      const doc = await requireSession(app).project.peek({ bank: req["bank"], map: req["map"] });
      if (!doc) throw new Error(`マップ ${req["bank"]}.${req["map"]} はありません`);
      return { width: doc.width, height: doc.height, cells: [...doc.grid.cells], border: [...doc.border.cells] };
    }
    const map = app.state.map;
    if (!map) throw new Error("マップが開かれていません");
    return { width: map.doc.width, height: map.doc.height, cells: [...map.doc.grid.cells], border: [...map.doc.border.cells] };
  },
  state: (app) => {
    app.changes.checkDirty(true);
    return describeState(app);
  },
  setting: (app, req) => {
    // 個人設定の値をこのセッションの間だけ変える（ファイルには保存しない）。
    (app.state.settings.data as unknown as Record<string, unknown>)[str(req, "key")] = req["value"];
    // テーマはすぐに画面（と道具のウィンドウ）へ当てる。ほかの設定は次に描くときに使われる。
    app.syncTheme();
    return null;
  },
  // 待っている個人設定の書き込みを済ませる（Rust の `exit` が終わる前に呼ぶ。待っていなければ何もしない。#406）
  "settings.flush": async (app) => {
    await app.state.settings.flushPending();
    return null;
  },
};
