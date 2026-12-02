import { openDialogs } from "../ui/Dialog";
import { inputKind, keyBelongsToControl, type ControlKind } from "./keyOwner";

/** 後ろを覆うダイアログが開いているか（Grosser Block のような覆わないウィンドウは数えない）。 */
export function modalOpen(): boolean {
  return openDialogs.some((d) => d.element.parentElement?.classList.contains("dialog-overlay") === true);
}

/** 部品の種類（キーを任せるかの判断に使う。#573）。 */
export function controlKind(target: EventTarget | null): ControlKind {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== "string") return "other";
  if (el instanceof HTMLInputElement) return inputKind(el.type);
  if (el.tagName === "TEXTAREA" || el.isContentEditable || el.closest?.(".cm-editor")) return "text";
  if (el.tagName === "SELECT") return "select";
  if (el.tagName === "BUTTON") return "button";
  return "other";
}

/**
 * このキーを、フォーカスのある部品に任せるか（true ならショートカットに使わない）。
 * 文字を打つ欄ではどのキーも、プルダウンでは修飾キーなしのキーを、チェック・ボタン・スライダーではその部品が使うキーだけを任せる
 * （決まりは `keyOwner.ts`）。どのショートカットもこれで判断する。
 */
export function isTyping(e: KeyboardEvent): boolean {
  return keyBelongsToControl(controlKind(e.target), e);
}
