/**
 * ポインタの押下の終わり方をそろえる部品（#573）。マップの面・イベントタブのマップ・接続のつまみ・道をなぞる画面などで共用する。
 */

/**
 * 押下の終わりを受ける: pointerup（全部のボタンを離したときだけ出る）は `end(e, false)`、
 * pointercancel と lostpointercapture は `end(e, true)`（取りやめ）。押していないときに来たものは `end` の側で無視する。
 */
export function watchPressEnd(element: HTMLElement | Window, end: (e: PointerEvent, cancelled: boolean) => void, capture = false): () => void {
  const up = (e: Event): void => end(e as PointerEvent, false);
  const cancel = (e: Event): void => end(e as PointerEvent, true);
  element.addEventListener("pointerup", up, capture);
  element.addEventListener("pointercancel", cancel, capture);
  element.addEventListener("lostpointercapture", cancel, capture);
  return () => {
    element.removeEventListener("pointerup", up, capture);
    element.removeEventListener("pointercancel", cancel, capture);
    element.removeEventListener("lostpointercapture", cancel, capture);
  };
}

/**
 * 押下が失われたか（ボタンを押していない本物の移動）。自動操作の合成のイベント（isTrusted が false）は
 * buttons が 0 のまま動かすことがあるので見ない。
 */
export function pressLost(e: PointerEvent): boolean {
  return e.isTrusted && e.buttons === 0;
}
