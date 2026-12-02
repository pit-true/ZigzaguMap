"""部品にフォーカスが残っていても、マップを押せばショートカットが効くことを確かめる（#573）。

  python tests/automation/focus_shortcut_check.py --rom <素の BPRJ のコピー> [--exe <zigzagumap.exe>]

- 起動は --automation・--profile（一時フォルダ）・画面外。ROM には書き込まない。
- 見ること:
  - ブラシの大きさ・形のプルダウン、スマートパス・オートペン・「移動許可も貼る」・「移動許可を自動で選ぶ」のチェック、
    移動エリアの透明度の小さなウィンドウのスライダーにフォーカスを入れる → マップを押して塗る → フォーカスが外れ、
    `key` の Ctrl+Z でマップが戻り、Ctrl+Y でまた塗られる（`cells` で比べる）。
  - プルダウンにフォーカスがあるとき: 修飾キーなしのキー（N・B・`[`・矢印）はプルダウンに届き、ショートカットは受けない。
    Ctrl+Z・Ctrl+Y はプルダウンの上でも効く。
  - 文字の入力欄の中の Ctrl+Z はマップを戻さない（欄の文字の取り消しに任せる）。
  - Alt を単独で押したあと（メニューのキー操作の状態）: Ctrl+Z はメニューに吸い込まれず元に戻す。終了の確認も出ない。
    マップを押すとキー操作の状態は解ける。
  - ボタンを重ねて押したあと（左で押して、右を離して終える）、ボタンを押していない移動で描かれない。
- 合成のイベントなので、プルダウンの項目が実際に変わるかは見ない（それは real_input_check.py で本物の入力で見る）。
"""
from __future__ import annotations

import argparse
import pathlib
import shutil
import sys
import tempfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from zz import Zigzagu  # noqa: E402

failures: list[str] = []
BLOCK = 0x0D


def check(cond: bool, what: str) -> None:
    print(("OK   " if cond else "失敗 ") + what)
    if not cond:
        failures.append(what)


def cells(z: Zigzagu) -> list[int]:
    return z.call({"cmd": "cells"})["cells"]


def focused(z: Zigzagu) -> str | None:
    f = z.call({"cmd": "ui.focused"})["focused"]
    return None if f is None else (f.get("id") or f.get("tag"))


def ctrl_key(z: Zigzagu, key: str, **extra) -> dict:
    return z.call({"cmd": "key", "key": key, "ctrl": True, **extra})


def paint_then_undo(z: Zigzagu, field: str, cell: tuple[int, int], how: str = "focus") -> None:
    """部品にフォーカスを入れて、マップを押して塗り、Ctrl+Z・Ctrl+Y を key で送る。"""
    z.call({"cmd": "selectBlock", "block": BLOCK})
    if how == "focus":
        z.call({"cmd": "focus", "id": field})
    check(focused(z) == field, f"{field}: フォーカスが入る（{focused(z)}）")
    before = cells(z)
    z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": list(cell)})
    painted = cells(z)
    check(painted != before, f"{field}: マップを押して塗れる")
    check(focused(z) is None, f"{field}: マップを押すとフォーカスが外れる（{focused(z)}）")
    r = ctrl_key(z, "z")
    check(r["prevented"] and cells(z) == before, f"{field}: そのあとの Ctrl+Z でマップが戻る")
    r = ctrl_key(z, "y")
    check(r["prevented"] and cells(z) == painted, f"{field}: Ctrl+Y でまた塗られる")
    z.call({"cmd": "undo"})


def check_focus_targets(z: Zigzagu) -> None:
    print("== プルダウン・チェック・スライダーのあとの Ctrl+Z")
    # ブラシのプルダウンは、人がマウスで選んだときと同じく値を変えてフォーカスを残す
    r = z.call({"cmd": "setField", "id": "tools.map.brushSize", "value": 2, "focus": True})
    check(r["focused"] is True, "setField の focus: true でプルダウンにフォーカスが残る")
    paint_then_undo(z, "tools.map.brushSize", (10, 10), how="kept")
    z.call({"cmd": "setField", "id": "tools.map.brushShape", "value": 1, "focus": True})
    paint_then_undo(z, "tools.map.brushShape", (14, 10), how="kept")
    z.call({"cmd": "setField", "id": "tools.map.brushSize", "value": 0})
    z.call({"cmd": "setField", "id": "tools.map.brushShape", "value": 0})
    for i, field in enumerate(["tools.smartPath", "autopen.enable", "map.pasteMovements", "map.autoMovement"]):
        paint_then_undo(z, field, (4 + i * 2, 4))
    # 透明度の小さなウィンドウ（後ろを覆わない浮いたウィンドウ）のスライダー
    z.call({"cmd": "action", "id": "view.opacity"})
    paint_then_undo(z, "view.opacity.slider", (6, 14))
    z.call({"cmd": "click", "id": "view.opacity.close"})


def check_select_keys(z: Zigzagu) -> None:
    print("== プルダウンの上のキー")
    tool0 = z.call({"cmd": "tool.state"})
    z.call({"cmd": "focus", "id": "tools.map.brushSize"})
    for key in ["n", "b", "[", "]", "ArrowDown", "ArrowUp", "Delete"]:
        r = z.call({"cmd": "key", "key": key})
        check((r["target"] or {}).get("id") == "tools.map.brushSize" and not r["prevented"], f"{key} はプルダウンに届き、ショートカットは受けない")
    tool1 = z.call({"cmd": "tool.state"})
    check(tool1.get("tool") == tool0.get("tool") and tool1.get("brushSize") == tool0.get("brushSize"), "道具とブラシの大きさは変わらない")
    # Ctrl+Z はプルダウンの上でも効く（マップを押さずに）
    z.call({"cmd": "selectBlock", "block": BLOCK})
    z.call({"cmd": "focus", "id": None})
    before = cells(z)
    z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": [20, 6]})
    painted = cells(z)
    z.call({"cmd": "focus", "id": "tools.map.brushSize"})
    r = ctrl_key(z, "z")
    check(r["prevented"] and cells(z) == before, "プルダウンにフォーカスがあっても Ctrl+Z は効く")
    r = ctrl_key(z, "y")
    check(r["prevented"] and cells(z) == painted, "プルダウンにフォーカスがあっても Ctrl+Y は効く")
    check(focused(z) == "tools.map.brushSize", "Ctrl+Z・Ctrl+Y のあともフォーカスはプルダウンに残る")
    z.call({"cmd": "undo"})
    z.call({"cmd": "focus", "id": None})


TEXT_FIELD = "tree.filter"  # マップの一覧の絞り込みの欄（どのタブでも見えている文字の入力欄）


def check_text_input(z: Zigzagu) -> None:
    print("== 文字の入力欄の中の Ctrl+Z")
    fid = TEXT_FIELD
    z.call({"cmd": "selectBlock", "block": BLOCK})
    before = cells(z)
    z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": [22, 8]})
    painted = cells(z)
    z.call({"cmd": "focus", "id": fid})
    r = ctrl_key(z, "z")
    check(not r["prevented"] and cells(z) == painted, "文字の入力欄の中の Ctrl+Z はマップを戻さない")
    r = z.call({"cmd": "key", "key": "n"})
    check(not r["prevented"], "文字の入力欄の中の N はショートカットにならない")
    # マップを押すと欄からフォーカスが外れ、Ctrl+Z が効く
    z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": [21, 8]})
    check(focused(z) is None, "マップを押すと文字の入力欄からもフォーカスが外れる")
    ctrl_key(z, "z")
    ctrl_key(z, "z")
    check(cells(z) == before, "そのあとの Ctrl+Z でマップが戻る")


def check_alt_menu(z: Zigzagu) -> None:
    print("== Alt を単独で押したあと")
    z.call({"cmd": "selectBlock", "block": BLOCK})
    before = cells(z)
    z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": [8, 18]})
    painted = cells(z)
    z.call({"cmd": "key", "key": "Alt"})
    r = ctrl_key(z, "z")
    check(cells(z) == before, "Alt のあとの Ctrl+Z はメニューに吸い込まれず元に戻す")
    r = ctrl_key(z, "z")
    st = z.call({"cmd": "state"})
    check(not st["dialogs"], f"Ctrl+Z を重ねても終了の確認などは出ない（{st['dialogs']}）")
    r = ctrl_key(z, "y")
    check(r["prevented"] and cells(z) == painted, "そのあとの Ctrl+Y も効く")
    # Alt のあとマップを押すと、キー操作の状態が解ける（N がメニューのアクセスキーにならず、道具の切り替えになる）
    z.call({"cmd": "key", "key": "Alt"})
    z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": [10, 18]})
    check(cells(z) != painted, "Alt のあとマップを押して塗れる")
    ctrl_key(z, "z")
    check(cells(z) == painted, "Alt のあとマップを押してからの Ctrl+Z も効く")
    ctrl_key(z, "z")
    z.call({"cmd": "key", "key": "b"})
    st = z.call({"cmd": "tool.state"})
    check(st.get("tool") == "fill" and not z.call({"cmd": "state"})["dialogs"], f"マップを押したあとは B が道具の切り替えになる（{st.get('tool')}）")
    z.call({"cmd": "key", "key": "n"})


def check_chord(z: Zigzagu) -> None:
    print("== ボタンを重ねて押したあと")
    z.call({"cmd": "selectBlock", "block": BLOCK})
    h0 = z.call({"cmd": "state"})["history"]
    before = cells(z)
    w = z.call({"cmd": "cells"})["width"]
    # 本物の入力では、左を押したまま右を押し、左を先に離すと、最後の pointerup は右ボタン（button 2）で来る
    z.call({"cmd": "mouse", "target": "map", "action": "down", "cell": [2, 17]})
    z.call({"cmd": "mouse", "target": "map", "action": "up", "cell": [2, 17], "button": "right"})
    after_up = cells(z)
    for x in (4, 6, 8):
        z.call({"cmd": "mouse", "target": "map", "action": "hover", "cell": [x, 17]})
    now = cells(z)
    check(now == after_up, "全部のボタンを離したあとは、押していない移動で描かれない")
    check(now[17 * w + 2] != before[17 * w + 2], "押したマスは塗られている")
    check(z.call({"cmd": "state"})["history"] == h0 + 1, "履歴は 1 件だけ増える")
    ctrl_key(z, "z")
    check(cells(z) == before, "Ctrl+Z で戻る")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rom", required=True)
    ap.add_argument("--exe")
    a = ap.parse_args()
    profile = tempfile.mkdtemp(prefix="zzm-focus-")
    try:
        with Zigzagu(a.exe, profile=profile, extra=["--mute-audio"]) as z:
            z.call({"cmd": "resize", "width": 1280, "height": 900})
            z.call({"cmd": "open", "rom": a.rom})
            z.call({"cmd": "selectMap", "bank": 3, "map": 0})
            z.call({"cmd": "tab", "name": "map"})
            z.call({"cmd": "key", "key": "n"})
            check_focus_targets(z)
            check_select_keys(z)
            check_text_input(z)
            check_alt_menu(z)
            check_chord(z)
    finally:
        shutil.rmtree(profile, ignore_errors=True)
    print("失敗: " + str(len(failures)))
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
