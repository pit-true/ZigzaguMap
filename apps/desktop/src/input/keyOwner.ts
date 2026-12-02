/**
 * キーを、フォーカスのある部品に任せるか（ショートカットに使わないか）を決める（#573）。DOM に触らない決まりの部分。
 *
 * - 文字を打つ欄（text・number などの INPUT、TEXTAREA、contentEditable、スクリプトエディタ）: どのキーも欄に任せる。
 * - プルダウン（SELECT）: Ctrl か Meta の付いたキー（元に戻す・やり直す・メニューのショートカットなど）はショートカットに使う。
 *   修飾キーなしのキー（N・B・S・M、`[` `]`、P、Delete、矢印、文字）はプルダウンに任せる（文字キーで項目を選ぶため）。
 * - チェックボックス・ラジオ・ボタン・スライダー（range）: 入力欄に数えない。ただし、その部品が自分で使うキー
 *   （チェックの Space、スライダーの矢印など）だけは部品に任せる。
 */

/** フォーカスのある部品の種類。 */
export type ControlKind = "text" | "select" | "check" | "radio" | "button" | "range" | "other";

/** 見るキーの中身。 */
export interface KeyInfo {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey?: boolean;
}

/** 文字を打つ欄に数えない INPUT の type。 */
const NON_TEXT_INPUTS: Readonly<Record<string, ControlKind>> = {
  checkbox: "check",
  radio: "radio",
  button: "button",
  submit: "button",
  reset: "button",
  image: "button",
  file: "button",
  color: "button",
  range: "range",
};

/** INPUT の type から部品の種類を決める（文字を打つ欄なら "text"）。 */
export function inputKind(type: string): ControlKind {
  return NON_TEXT_INPUTS[type.toLowerCase()] ?? "text";
}

/** 部品が自分で使うキー（修飾キーなし）。 */
const OWN_KEYS: Readonly<Record<ControlKind, readonly string[]>> = {
  text: [],
  select: [],
  other: [],
  check: [" "],
  radio: [" ", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"],
  button: [" ", "Enter"],
  range: ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"],
};

/** このキーを部品に任せるか（true ならショートカットには使わない）。 */
export function keyBelongsToControl(kind: ControlKind, key: KeyInfo): boolean {
  if (kind === "text") return true;
  const modified = key.ctrlKey || key.metaKey;
  if (kind === "select") return !modified;
  if (kind === "other" || modified || key.altKey) return false;
  return OWN_KEYS[kind].includes(key.key);
}
