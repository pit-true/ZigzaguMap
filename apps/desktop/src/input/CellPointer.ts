import { pressLost, watchPressEnd } from "./pressEnd";
import { releaseFocusForPress } from "./pressFocus";
import type { Cell } from "../ui/map/MapView";

/** 押したボタンと修飾キー。 */
export interface Gesture {
  /** 0 = 左、2 = 右。 */
  readonly button: number;
  readonly ctrl: boolean;
  readonly shift: boolean;
  /** Alt（Phase3 #233 の 2 マスの入れ替え）。 */
  readonly alt: boolean;
}

/** 動かしたときの修飾キー（押したときの `Gesture` と違い、ドラッグの途中で変わる。Phase5 #389 の直線の Shift）。 */
export interface LiveKeys {
  readonly shift: boolean;
}

/** マス目の上でのマウス操作の受け手。`move` はドラッグ中にマスが変わったときだけ呼ぶ。 */
export interface CellPointerHandlers {
  down(cell: Cell, gesture: Gesture): void;
  move?(cell: Cell, gesture: Gesture, live: LiveKeys): void;
  /** 離したとき。マス目の外で離したら cell は null。 */
  up?(cell: Cell | null, gesture: Gesture): void;
  /** 押していないときのマウス移動（ステータスバー用）。マス目の外なら null。 */
  hover?(cell: Cell | null): void;
  /** 押下の取りやめ（pointercancel など）。無ければ、マス目の外で離したときと同じく `up(null, gesture)` を呼ぶ。 */
  cancel?(gesture: Gesture): void;
}

/**
 * 要素の上のマウス操作をマス目の操作に変える。ドラッグ中は要素の外に出ても追い、
 * 同じマスの上での細かい動きは無視する（AdvanceMap と同じく、通ったマスだけに反応する。線の補間はしない）。
 *
 * - 押したときは、ほかの部品に残っているフォーカスを外す（pointerdown を取り消すので、ふつうはフォーカスが動かない。#573）。
 * - 押下は、全部のボタンを離した pointerup で終える（ボタンを重ねて押しても、押し始めのボタンの操作として終える）。
 *   pointercancel・ポインタの捕まえが外れたとき（lostpointercapture）・ボタンを押していない本物の移動では取りやめる（`cancel`）。
 */
export function attachCellPointer(
  element: HTMLElement,
  cellAt: (e: MouseEvent) => Cell | null,
  handlers: CellPointerHandlers,
): void {
  let gesture: Gesture | null = null;
  let pointerId = -1;
  let last: Cell | null = null;

  element.addEventListener("pointerdown", (e) => {
    if (gesture || (e.button !== 0 && e.button !== 2)) return;
    const cell = cellAt(e);
    if (!cell) return;
    e.preventDefault();
    if (!releaseFocusForPress(element, e)) return;
    // 自動操作で作ったイベントは捕まえられないことがあるので、失敗しても続ける。
    try {
      element.setPointerCapture(e.pointerId);
    } catch {
      /* 何もしない */
    }
    gesture = { button: e.button, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey };
    pointerId = e.pointerId;
    last = cell;
    handlers.down(cell, gesture);
  });
  /** 押下を終える（`cancelled` なら取りやめ）。 */
  const end = (e: PointerEvent, cancelled: boolean): void => {
    if (!gesture || e.pointerId !== pointerId) return;
    const g = gesture;
    gesture = null;
    last = null;
    if (element.hasPointerCapture(e.pointerId)) element.releasePointerCapture(e.pointerId);
    if (cancelled && handlers.cancel) handlers.cancel(g);
    else handlers.up?.(cancelled ? null : cellAt(e), g);
  };
  element.addEventListener("pointermove", (e) => {
    const cell = cellAt(e);
    if (gesture && pressLost(e)) end(e, true);
    if (!gesture) {
      handlers.hover?.(cell);
      return;
    }
    handlers.hover?.(cell);
    if (!cell || (last && last.x === cell.x && last.y === cell.y)) return;
    last = cell;
    handlers.move?.(cell, gesture, { shift: e.shiftKey });
  });
  watchPressEnd(element, end);
  element.addEventListener("pointerleave", () => {
    if (!gesture) handlers.hover?.(null);
  });
}
