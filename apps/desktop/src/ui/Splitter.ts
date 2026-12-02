import { releaseFocusOnPress } from "../input/pressFocus";

/** 押下の終わり（離した・取りやめ・捕まえが外れた）。 */
const ENDS = ["pointerup", "pointercancel", "lostpointercapture"] as const;

/** 左の欄の幅を変える分割バー（ドラッグで幅を変え、離したら `onDone` で知らせる）。 */
export class Splitter {
  readonly element: HTMLElement;

  constructor(
    private readonly target: HTMLElement,
    private readonly min: number,
    private readonly onDone: (width: number) => void,
  ) {
    this.element = document.createElement("div");
    this.element.className = "splitter";
    this.element.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      releaseFocusOnPress(this.element, e);
      this.element.setPointerCapture(e.pointerId);
      const startX = e.clientX;
      const startWidth = target.offsetWidth;
      const move = (ev: PointerEvent): void => this.resize(startWidth + ev.clientX - startX);
      // 離したとき・取りやめ・捕まえが外れたときに終える（そこまでの幅で決める。#573）
      const up = (): void => {
        this.element.removeEventListener("pointermove", move);
        for (const type of ENDS) this.element.removeEventListener(type, up);
        onDone(target.offsetWidth);
      };
      this.element.addEventListener("pointermove", move);
      for (const type of ENDS) this.element.addEventListener(type, up);
    });
  }

  /** 幅を変えて知らせる（ドラッグして離したときと同じ。自動操作から使う）。決まった幅を返す。 */
  setWidth(width: number): number {
    this.resize(width);
    this.onDone(this.target.offsetWidth);
    return this.target.offsetWidth;
  }

  /** 幅を変える（`min` 以上、ウィンドウの幅 - 300 以下）。 */
  private resize(width: number): void {
    const max = Math.max(this.min, window.innerWidth - 300);
    this.target.style.width = `${Math.min(max, Math.max(this.min, width))}px`;
  }
}
