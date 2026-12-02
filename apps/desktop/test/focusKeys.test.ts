import { describe, expect, it } from "vitest";
import { inputKind, keyBelongsToControl, type ControlKind, type KeyInfo } from "../src/input/keyOwner";
import { focusTargetOf, movePressFocus, type FocusNode } from "../src/input/pressFocus";

// #573: キーを部品に任せるか（ショートカットに使わないか）の決まりと、pointerdown を取り消す面を押したときのフォーカスの動き。

const key = (k: string, mods: Partial<KeyInfo> = {}): KeyInfo => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...mods });
const ctrl = (k: string): KeyInfo => key(k, { ctrlKey: true });

describe("inputKind", () => {
  it("文字を打つ INPUT と、そうでないもの", () => {
    for (const t of ["text", "number", "search", "password", "email", "url", "tel", ""]) expect(inputKind(t)).toBe("text");
    expect(inputKind("checkbox")).toBe("check");
    expect(inputKind("radio")).toBe("radio");
    expect(inputKind("range")).toBe("range");
    for (const t of ["button", "submit", "reset", "color", "file"]) expect(inputKind(t)).toBe("button");
    expect(inputKind("CHECKBOX")).toBe("check");
  });
});

describe("keyBelongsToControl", () => {
  const shortcuts: KeyInfo[] = [ctrl("z"), ctrl("y"), key("z", { ctrlKey: true, metaKey: false }), key("z", { metaKey: true }), ctrl("s"), ctrl("c"), ctrl("v"), ctrl("d")];
  const plain: KeyInfo[] = ["n", "b", "s", "m", "[", "]", "p", "v", "c", "Delete", "ArrowDown", "ArrowUp", "a", "F5"].map((k) => key(k));

  it("文字を打つ欄では、Ctrl 付きも含めてどのキーも欄に任せる", () => {
    for (const k of [...shortcuts, ...plain, key(" ")]) expect(keyBelongsToControl("text", k)).toBe(true);
  });

  it("プルダウンでは、Ctrl か Meta の付いたキーだけショートカットに使う", () => {
    for (const k of shortcuts) expect(keyBelongsToControl("select", k)).toBe(false);
    for (const k of plain) expect(keyBelongsToControl("select", k)).toBe(true);
    // Shift だけでは修飾に数えない（Shift+文字も項目の選択に使う）
    expect(keyBelongsToControl("select", key("N", { shiftKey: true } as Partial<KeyInfo>))).toBe(true);
  });

  it("チェック・ラジオ・ボタン・スライダーは入力欄に数えないが、その部品が使うキーは任せる", () => {
    const own: Record<Exclude<ControlKind, "text" | "select" | "other">, string[]> = {
      check: [" "],
      radio: [" ", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"],
      button: [" ", "Enter"],
      range: ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"],
    };
    for (const [kind, keys] of Object.entries(own) as [ControlKind, string[]][]) {
      for (const k of shortcuts) expect(keyBelongsToControl(kind, k)).toBe(false);
      for (const k of ["n", "b", "[", "]", "p", "Delete"]) expect(keyBelongsToControl(kind, key(k))).toBe(false);
      for (const k of keys) expect(keyBelongsToControl(kind, key(k))).toBe(true);
      // Ctrl を付けたら部品のキーでもショートカットへ
      for (const k of keys) expect(keyBelongsToControl(kind, ctrl(k))).toBe(false);
    }
    expect(keyBelongsToControl("check", key("ArrowDown"))).toBe(false);
  });

  it("それ以外（本文・div など）ではどのキーもショートカットに使う", () => {
    for (const k of [...shortcuts, ...plain, key(" ")]) expect(keyBelongsToControl("other", k)).toBe(false);
  });
});

/** DOM の無い所で使う、要素の代わり。 */
class Fake implements FocusNode {
  parentElement: Fake | null = null;
  tabIndex = -1;
  focused = 0;
  blurred = 0;
  constructor(
    readonly name: string,
    private readonly attrs: string[] = [],
    tabIndex = -1,
  ) {
    this.tabIndex = tabIndex;
  }
  child(c: Fake): Fake {
    c.parentElement = this;
    return c;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.includes(name);
  }
  contains(other: FocusNode | null): boolean {
    for (let n = other as Fake | null; n; n = n.parentElement) if (n === this) return true;
    return false;
  }
  focus(): void {
    this.focused++;
  }
  blur(): void {
    this.blurred++;
  }
}

describe("movePressFocus", () => {
  const build = () => {
    const body = new Fake("body");
    const view = body.child(new Fake("view"));
    const stage = view.child(new Fake("stage"));
    const canvas = stage.child(new Fake("canvas"));
    const select = body.child(new Fake("select", [], 0));
    const handle = stage.child(new Fake("handle", ["tabindex"], 0));
    const bar = body.child(new Fake("bar", ["tabindex"], 0));
    const axis = bar.child(new Fake("axis"));
    return { body, stage, canvas, select, handle, bar, axis };
  };

  it("ほかの部品（プルダウン）に残っているフォーカスを外す", () => {
    const d = build();
    expect(movePressFocus(d.stage, d.canvas, d.select, d.body)).toBe("blur");
    expect(d.select.blurred).toBe(1);
  });

  it("フォーカスが本文にあるときと、無いときは何もしない", () => {
    const d = build();
    expect(movePressFocus(d.stage, d.canvas, d.body, d.body)).toBe("keep");
    expect(movePressFocus(d.stage, d.canvas, null, d.body)).toBe("keep");
    expect(d.body.blurred).toBe(0);
  });

  it("押した面の中の部品にフォーカスがあれば、そのままにする", () => {
    const d = build();
    expect(movePressFocus(d.stage, d.canvas, d.handle, d.body)).toBe("keep");
    expect(d.handle.blurred).toBe(0);
  });

  it("押した所の親にフォーカスを受ける要素があれば、ふつうの画面と同じくそこへ移す", () => {
    const d = build();
    expect(focusTargetOf(d.axis)).toBe(d.bar);
    expect(movePressFocus(d.axis, d.axis, d.select, d.body)).toBe("focus");
    expect(d.bar.focused).toBe(1);
    expect(d.select.blurred).toBe(0);
    // すでにそこにあれば動かさない（再生のバーのキーが効いたまま）
    expect(movePressFocus(d.axis, d.axis, d.bar, d.body)).toBe("keep");
    expect(d.bar.focused).toBe(1);
  });

  it("無効な部品と本文は、フォーカスを受ける要素に数えない", () => {
    const body = new Fake("body", ["tabindex"], 0);
    (body as unknown as { tagName: string }).tagName = "BODY";
    const button = body.child(new Fake("button", [], 0));
    (button as unknown as { disabled: boolean }).disabled = true;
    const inner = button.child(new Fake("inner"));
    expect(focusTargetOf(inner)).toBe(null);
  });
});
