import type { MapId } from "@zigzagumap/core";
import { jaComposite } from "../i18n/ja.composite";
import { EdgeMenu } from "../ui/connection/EdgeMenu";
import { EdgeResize } from "../ui/connection/EdgeResize";
import type { EventTab } from "../ui/event/EventTab";
import { ConnectionHandles } from "../ui/map/ConnectionHandles";
import { DiveOverlay } from "../ui/map/DiveOverlay";
import { EdgeHandles } from "../ui/map/EdgeHandles";
import { NeighborLayer } from "../ui/map/NeighborLayer";
import { installViewExtras } from "../ui/map/viewExtras";
import type { MapCells } from "../input/MapCells";
import type { MapTab } from "../ui/tabs/MapTab";
import type { MovementTab } from "../ui/tabs/MovementTab";
import { BlockUsagePanel } from "../ui/usage/BlockUsagePanel";
import { UsageMarks } from "../ui/usage/UsageMarks";
import type { Actions } from "./Actions";
import { BlockUsageService } from "./BlockUsageService";
import { CompositeImage } from "./CompositeImage";
import type { EditorState } from "./EditorState";
import { NeighborService } from "./neighbors/NeighborService";

/** MapExtras を付けるタブ。 */
export interface MapExtraTabs {
  readonly map: MapTab;
  readonly movement: MovementTab;
  readonly event: EventTab;
}

/**
 * Phase3 でマップの表示に足したもの（隣のマップの帯、ダイブ先の重ね表示、帯と辺のつまみ、ブロックの使用回数と使用の印、
 * 画像のコピー、Ctrl の表示の補助）。作るときに 3 つのタブへ取り付け、`image.copy*` のアクションを登録する。
 */
export class MapExtras {
  /** 隣のマップの帯（Phase3 #223。マップ・移動エリア・イベントの 3 タブで同じものを描く）。 */
  readonly neighbors: NeighborService;
  /** Space で重ねるダイブ先・浮上先（マップタブとイベントタブ）。 */
  readonly diveOverlays: DiveOverlay[];
  /** 隣の帯の角と辺のつまみ（マップタブ）。 */
  readonly connectionHandles: ConnectionHandles;
  readonly edgeHandles: EdgeHandles;
  /** 辺のつまみのドラッグでのリサイズ（#231）。 */
  readonly edgeResize: EdgeResize;
  /** 辺のつまみの右クリックのメニュー（Phase5 #390 の窓の入口を足す）。 */
  readonly edgeMenu: EdgeMenu;
  /** ブロックの使用回数の索引（#235）。 */
  readonly blockUsage: BlockUsageService;
  /** 接続している全マップ（か今のマップ）の画像（#246）。 */
  readonly composite: CompositeImage;
  /** 使用の印（#235。マップタブと移動エリアタブ）。 */
  readonly usageMarks: { readonly map: UsageMarks; readonly movement: UsageMarks };
  /** 隣のマップの帯（マップ・移動エリア・イベントの各タブ。Phase4 の機能が帯の上に描き足す）。 */
  readonly neighborLayers: { readonly map: NeighborLayer; readonly movement: NeighborLayer; readonly event: NeighborLayer };

  constructor(
    state: EditorState,
    actions: Actions,
    private readonly tabs: MapExtraTabs,
    openMap: (id: MapId) => Promise<void>,
  ) {
    const { map: mapTab, movement: movementTab, event: eventTab } = tabs;
    this.neighbors = new NeighborService(state);
    // 境界をまたぐ描画（#234）: 描く道具に隣の帯を教える
    mapTab.painter.cells.neighbors = this.neighbors;
    movementTab.painter.cells.neighbors = this.neighbors;
    // ダブルクリックで別のマップを開くときは、その 2 回の押下で描いた分を先に取り消す（#292。描く道具のあるタブ）
    const openAfterRetract =
      (cells: MapCells | null) =>
      async (id: MapId): Promise<void> => {
        if (cells) await cells.retractPresses();
        await openMap(id);
      };
    const openFrom = { map: openAfterRetract(mapTab.painter.cells), movement: openAfterRetract(movementTab.painter.cells), event: openMap };
    // Space でダイブ先・浮上先を重ねる（#232。マップタブとイベントタブ）
    this.diveOverlays = [new DiveOverlay(mapTab.view, state, "map", openFrom.map), new DiveOverlay(eventTab.view, state, "event", openFrom.event)];
    const layers = ([[mapTab.view, "map"], [movementTab.view, "movement"], [eventTab.view, "event"]] as const).map(
      ([view, tab]) => new NeighborLayer(view, state, this.neighbors, openFrom[tab], { tab, movement: tab === "movement", clones: tab === "event" }),
    );
    this.neighborLayers = { map: layers[0]!, movement: layers[1]!, event: layers[2]! };
    // 帯の上のクローンの吹き出し（#345）
    eventTab.onBand = (cell) => layers[2]!.bandContains(cell);
    // 隣の帯のつまみ（マップタブだけ。#229）
    this.connectionHandles = new ConnectionHandles(mapTab.view, state, this.neighbors, layers[0]!);
    // 主マップの辺のつまみ（右クリックで接続のメニュー。#230）
    this.edgeResize = new EdgeResize(state);
    this.edgeMenu = new EdgeMenu(state);
    this.edgeHandles = new EdgeHandles(mapTab.view, state, this.edgeMenu, this.edgeResize);
    // ブロックの使用回数・移動許可の自動選択・使用の印（#235）
    this.blockUsage = new BlockUsageService(state);
    // ミキシングバッグで描くときの移動許可（#236）
    mapTab.painter.usage = this.blockUsage;
    // 範囲を動かした跡の移動許可（Phase7 #516）
    mapTab.painter.select.usage = this.blockUsage;
    this.tabs.movement.painter.select.usage = this.blockUsage;
    // 画像のコピー（#246）: ツール > マップの画像をコピー／接続している全マップの画像をコピー
    this.composite = new CompositeImage(state);
    for (const whole of [false, true]) {
      for (const events of ["none", "persons", "all"] as const) {
        actions.register(`image.${whole ? "copyWhole" : "copyMap"}.${events}`, async () => {
          const r = await this.composite.copy({ whole, events, ask: true });
          if (r) state.setStatus(jaComposite.copied(r.width, r.height, r.maps, r.scale));
        });
      }
    }
    mapTab.insertSide(new BlockUsagePanel(state, this.blockUsage).element);
    this.usageMarks = { map: new UsageMarks(mapTab.view, state, "map", this.blockUsage), movement: new UsageMarks(movementTab.view, state, "movement", this.blockUsage) };
    // Ctrl で重ね描きを隠す・ステータスバーの補助の欄（#238）
    for (const [view, tab] of [[mapTab.view, "map"], [movementTab.view, "movement"], [eventTab.view, "event"]] as const) installViewExtras(view, state, tab, this.neighbors);
  }

  /** 隣のマップを読み込んでから書く操作（境界をまたぐ描画。#234）が残っていないことを待つ（自動操作用）。 */
  async settlePainting(): Promise<void> {
    await this.tabs.map.painter.cells.settle();
    await this.tabs.movement.painter.cells.settle();
  }

  /**
   * 隣のマップの読み込みを待っている描画（マップタブ・移動エリアタブ）が済んでから `step` を実行する（元に戻す・やり直す。#574）。
   * 待っているものが無ければ、その場で実行して結果を返す（ふつうの場合。遅れない）。待つときは、その列の後ろに並べるので、
   * 続けて押した元に戻す・あとから描いたものとの順は入れ替わらない。
   */
  afterPainting<T>(step: () => T): T | Promise<T> {
    const busy = [this.tabs.map.painter.cells, this.tabs.movement.painter.cells].filter((c) => c.pending);
    const [first, ...rest] = busy;
    if (!first) return step();
    return first.enqueue(async () => {
      for (const c of rest) await c.settle();
      return step();
    });
  }
}
