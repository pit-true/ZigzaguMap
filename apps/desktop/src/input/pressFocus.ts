/**
 * pointerdown を取り消す面（マップ・ブロックパレット・接続のつまみなど）を押したときのフォーカスの動き（#573）。
 *
 * pointerdown で `preventDefault()` を呼ぶと mousedown が出ず、ふつうなら押した場所へ移るはずのフォーカスが、
 * 前に使ったプルダウンやチェックに残ってしまう（そのまま Ctrl+Z を押すと、ショートカットに届かない）。
 * そこで、押したときに、ふつうの画面と同じ動きをこちらで行う。
 * - 押した所か、その親に、フォーカスを受ける部品（tabindex の付いた要素やボタンなど）があれば、そこへ移す。
 * - 無ければ、ほかの部品に残っているフォーカスを外す（文字の入力欄の値は、ほかの場所を押したときと同じく change で確定する）。
 * - 今のフォーカスが押した面の中の部品なら、そのままにする（仮の主人公のつまみの矢印キーなど）。
 */
import { modalOpen } from "./keyGuards";

/** フォーカスを見るのに使う要素の形（テストで DOM の無いものを渡せるよう、使う所だけにしている）。 */
export interface FocusNode {
  readonly parentElement: FocusNode | null;
  readonly tabIndex: number;
  hasAttribute(name: string): boolean;
  contains(other: FocusNode | null): boolean;
  focus(options?: FocusOptions): void;
  blur(): void;
}

/** ここで止める（フォーカスを受ける部品として数えない）要素。 */
function focusable(el: FocusNode): boolean {
  const e = el as FocusNode & { disabled?: boolean; tagName?: string; isContentEditable?: boolean };
  if (e.disabled === true) return false;
  if (e.tagName === "BODY" || e.tagName === "HTML") return false;
  return el.hasAttribute("tabindex") || el.tabIndex >= 0 || e.isContentEditable === true;
}

/** 押した所から親へたどり、フォーカスを受ける最初の要素（無ければ null）。 */
export function focusTargetOf(target: FocusNode | null): FocusNode | null {
  for (let el = target; el; el = el.parentElement) if (focusable(el)) return el;
  return null;
}

/**
 * 押した面 `surface` の中の `target` を押したときに、フォーカスを動かす（どうしたかを返す）。
 * `active` は今のフォーカス（`document.activeElement`）、`body` は `document.body`。
 */
export function movePressFocus(surface: FocusNode, target: FocusNode | null, active: FocusNode | null, body: FocusNode | null): "keep" | "focus" | "blur" {
  const dest = focusTargetOf(target);
  if (dest) {
    if (dest === active) return "keep";
    dest.focus({ preventScroll: true });
    return "focus";
  }
  if (!active || active === body || surface.contains(active)) return "keep";
  active.blur();
  return "blur";
}

/** pointerdown を取り消す面で、押したときに呼ぶ（ふつうの画面と同じくフォーカスを動かす）。 */
export function releaseFocusOnPress(surface: HTMLElement, e: Event): void {
  const node = (el: unknown): FocusNode | null => (el instanceof HTMLElement ? (el as unknown as FocusNode) : null);
  movePressFocus(node(surface)!, node(e.target), node(document.activeElement), node(document.body));
}

/**
 * フォーカスを動かしてから、その押下を続けてよいかを返す。外した欄の値が確定できず、エラーのダイアログが
 * 出たときは false（押下を始めない）。`dialogOpen` は後ろを覆うダイアログが開いているか（ふつうは keyGuards の modalOpen）。
 */
export function pressAfterFocus(dialogOpen: () => boolean, move: () => void): boolean {
  const before = dialogOpen();
  move();
  return before || !dialogOpen();
}

/** `releaseFocusOnPress` を呼び、押下を続けてよいかを返す（`pressAfterFocus`）。 */
export function releaseFocusForPress(surface: HTMLElement, e: Event): boolean {
  return pressAfterFocus(modalOpen, () => releaseFocusOnPress(surface, e));
}
