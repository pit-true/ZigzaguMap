import type { MapView } from "../map/MapView";
import { pressLost, watchPressEnd } from "../../input/CellPointer";
import { releaseFocusOnPress } from "../../input/pressFocus";
import { modalOpen } from "../../input/keyGuards";

/** マス（マップの外も含む。左・上の外は負の値）。 */
export interface RawCell {
  readonly x: number;
  readonly y: number;
}

/** 押したときのボタンと修飾キー（Phase5 #399・#400。Shift＋クリックの複数選択、Shift＋右ドラッグのルーラー）。 */
export interface PressInfo {
  /** 0 = 左、2 = 右。 */
  readonly button: number;
  readonly shift: boolean;
}

/** マップ上の操作の受け手（イベントタブ）。 */
export interface EventMapHandlers {
  /**
   * 押した（Shift を押していなければ、左右どちらのボタンでも同じ）。イベントをつかんだら（Shift＋ドラッグの矩形・ルーラーを始めたら）true。
   */
  press(cell: RawCell, info: PressInfo): boolean;
  /** つかんだまま別のマスへ動かした。 */
  drag(cell: RawCell): void;
  /** 離した。 */
  release(): void;
  /** ダブルクリック。 */
  activate(cell: RawCell): void;
  /** ボタンを押していないときのマウス移動（ステータスバー）。マップの外なら null。 */
  hover(cell: RawCell | null): void;
  /** 右クリックのメニュー（`x`・`y` は画面の位置）。 */
  contextMenu?(cell: RawCell, x: number, y: number): void;
}

/**
 * イベントタブのマップ上のマウス操作（AdvanceMap の EventBox）。
 * - 左・右どちらのボタンでもクリックで選び、ドラッグで動かす（AdvanceMap はボタンを区別しない）。
 * - ドラッグはマップの外まで追い、外のマスの座標も渡す（AdvanceMap と同じく範囲外の座標になる）。
 * - 同じマスの上の細かい動きは無視する。
 */
export class EventMapInput {
  private dragging: { pointerId: number; button: number; last: RawCell } | null = null;

  constructor(
    private readonly view: MapView,
    handlers: EventMapHandlers,
  ) {
    const stage = view.stage;
    stage.addEventListener("pointerdown", (e) => {
      if (this.dragging || (e.button !== 0 && e.button !== 2)) return;
      const cell = this.cellAt(e);
      if (!cell || !this.inside(cell)) return;
      e.preventDefault();
      // 外したフォーカスの欄の値が確定できず、エラーのダイアログが出たときは押さない
      const modal = modalOpen();
      releaseFocusOnPress(stage, e);
      if (!modal && modalOpen()) return;
      if (!handlers.press(cell, { button: e.button, shift: e.shiftKey })) return;
      // 自動操作で作ったイベントは捕まえられないことがあるので、失敗しても続ける。
      try {
        stage.setPointerCapture(e.pointerId);
      } catch {
        /* 何もしない */
      }
      this.dragging = { pointerId: e.pointerId, button: e.button, last: cell };
    });
    stage.addEventListener("pointermove", (e) => {
      const cell = this.cellAt(e);
      if (this.dragging && pressLost(e)) finish(e);
      const d = this.dragging;
      if (!d) {
        handlers.hover(cell && this.inside(cell) ? cell : null);
        return;
      }
      if (!cell || (cell.x === d.last.x && cell.y === d.last.y)) return;
      d.last = cell;
      handlers.drag(cell);
    });
    // 全部のボタンを離した pointerup で終える。pointercancel・捕まえが外れたとき・ボタンを押していない本物の移動でも終える（#573。
    // 動かした分はそのまま 1 回の操作として閉じる）
    const finish = (e: PointerEvent): void => {
      const d = this.dragging;
      if (!d || e.pointerId !== d.pointerId) return;
      this.dragging = null;
      if (stage.hasPointerCapture(e.pointerId)) stage.releasePointerCapture(e.pointerId);
      handlers.release();
    };
    watchPressEnd(stage, finish);
    stage.addEventListener("pointerleave", () => {
      if (!this.dragging) handlers.hover(null);
    });
    stage.addEventListener("contextmenu", (e) => {
      const cell = this.cellAt(e);
      if (!cell || !this.inside(cell) || !handlers.contextMenu) return;
      e.preventDefault();
      handlers.contextMenu(cell, e.clientX, e.clientY);
    });
    stage.addEventListener("dblclick", (e) => {
      const cell = this.cellAt(e);
      if (cell && this.inside(cell)) handlers.activate(cell);
    });
  }

  /** マウスの位置のマス（主マップの左上が原点。マップの外も含む）。マップが無ければ null。 */
  private cellAt(e: MouseEvent): RawCell | null {
    if (this.view.stage.clientWidth === 0) return null;
    return this.view.rawCellAt(e);
  }

  /** 主マップの中か（隣のマップの帯の上は含めない）。 */
  private inside(cell: RawCell): boolean {
    const size = this.view.mapSize;
    return cell.x >= 0 && cell.y >= 0 && cell.x < size.width && cell.y < size.height;
  }
}
