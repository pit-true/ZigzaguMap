"""1 回の押下が履歴 1 件になること（#574）を、素の ROM のコピーで確かめる。

  python tests/automation/press_history_check.py --rom <素の BPRJ のコピー> [--exe <zigzagumap.exe>] [--seed 574] [--trials 240] [--only <名前> ...]

- 起動は --automation・--profile（一時フォルダ）。ROM には書き込まない。
- 見ること（`--only` で選べる。名前は下の CHECKS のキー）:
  - bagUnused: 袋に「どのマップでも使っていないブロック」を入れ、「移動許可を自動で選ぶ」オン・隣の帯オフで、大きさ 3 のブラシで
    横にドラッグする。履歴は 1 件増え（名前は「ブロックと移動許可を塗る」）、元に戻す 1 回でドラッグの分が全部戻る。
    使っていないブロックを描いたマスの移動許可は変わらない（今までと同じ結果）。
  - bagTriple: 袋にトリプルレイヤーの次の番号を入れ、「自動で選ぶ」オフで描く。押したマスで何も書けなくても、
    前の操作（直前のクリック）にはまとめず、元に戻す 1 回で前の操作が残る。Ctrl+Z（`key`）でも同じ。
  - waitUndo: 隣のマップへはみ出して描き（読み込みを待つ。`paint.loadDelay` で待ちを長くする）、ボタンを押したまま元に戻す
    （`undo` の命令と Ctrl+Z）を送る。描いた分が戻り、前の操作は残る。続けて 2 回押しても順は入れ替わらない。
  - pressUndo: 押したまま元に戻して描き続ける（待ちのあるときと無いとき）、押したまま Ctrl+Z・Ctrl+Y、離したあとの
    Ctrl+Z 3 回・Ctrl+Y 1 回の順、袋で隣の帯をダブルクリックして開いたときの取り消し。
  - fuzz: 種を固定した乱数で、道具（鉛筆・ブラシ 1〜9 の正方形と円・袋（重み、使っていないブロック、トリプルレイヤーの次の番号）・
    スタンプ・スマートパス・オートペン・塗りつぶし・矩形塗り・入れ替え・マップシフト・選択の道具・移動エリアタブ）、
    隣の帯のオン・オフ、「自動で選ぶ」、位置とドラッグを変えながら --trials 回描く。1 回の押下ごとに、
    「書き換えたら履歴 +1（何も書かなければ +0。同じ値を書いたときは +1 もある）、元に戻す 1 回でその押下の分だけが全部戻る（前の操作は残る）、やり直すで戻る」を見る。
    主マップと隣のマップの配置（ブロックと移動許可）を比べる。
"""
from __future__ import annotations

import argparse
import pathlib
import random
import sys
import tempfile
import time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from zz import Zigzagu  # noqa: E402

failures: list[str] = []
PRIMARY = 0x08298B44
POND = [0x120, 0x123, 0x121, 0x12A, 0x12B, 0x12C, 0x132, 0x133, 0x134]
MAIN = (3, 0)


def check(cond: bool, what: str) -> None:
    print(("OK   " if cond else "失敗 ") + what, flush=True)
    if not cond:
        failures.append(what)


def history(z: Zigzagu) -> int:
    return z.call({"cmd": "state"})["history"]


def cells_of(z: Zigzagu, bank: int, mapn: int) -> list[int]:
    return z.call({"cmd": "cells", "bank": bank, "map": mapn})["cells"]


def make_triple(z: Zigzagu, n: int) -> None:
    info = z.call({"cmd": "blockInfo", "block": n})
    attr = (info["attribute"] & 0x0FFFFFFF) | 0x30000000
    z.call({"cmd": "command", "name": "setBlock", "args": {"tileset": PRIMARY, "secondary": False, "block": n, "attribute": attr}})


def unused_blocks(z: Zigzagu, count: int) -> list[int]:
    out = []
    for b in range(1, 0x80):
        if z.call({"cmd": "blockUsage", "block": b})["mostMovement"] is None:
            out.append(b)
            if len(out) == count:
                break
    return out


def reset_tools(z: Zigzagu) -> None:
    z.call({"cmd": "tool.set", "tool": "pencil", "smartPath": False, "brushSize": 1, "brushShape": "square"})
    z.call({"cmd": "bag.set", "blocks": []})
    z.call({"cmd": "autopen.set", "active": False})


def check_bag_unused(z: Zigzagu, ctx: dict) -> None:
    z.call({"cmd": "setting", "key": "neighborView", "value": "off"})
    z.call({"cmd": "selectMap", "bank": 3, "map": 0})
    z.call({"cmd": "tab", "name": "map"})
    reset_tools(z)
    w = z.call({"cmd": "cells"})["width"]
    used = 0x01
    unused = ctx["unused"][0]
    z.call({"cmd": "setField", "id": "map.autoMovement", "value": True})
    z.call({"cmd": "tool.set", "brushSize": 3, "brushShape": "square"})
    for seed in (5, 7, 11):
        z.call({"cmd": "bag.set", "blocks": [used, unused], "seed": seed})
        z.call({"cmd": "selectBlock", "block": used})
        before = cells_of(z, *MAIN)
        h0 = history(z)
        z.call({"cmd": "mouse", "target": "map", "action": "drag", "cell": [2, 6], "to": [w - 3, 6], "steps": w - 5})
        after = cells_of(z, *MAIN)
        rows = z.call({"cmd": "editHistory.state"})["rows"]
        check(history(z) == h0 + 1, f"袋に使っていないブロック（{unused:#x}）・自動で選ぶ: 1 回のドラッグで履歴 +1（種 {seed}、+{history(z) - h0}）")
        check(rows[0]["text"].startswith("ブロックと移動許可を塗る"), f"履歴の名前は「ブロックと移動許可を塗る」（{rows[0]['text']}）")
        z.call({"cmd": "undo"})
        check(cells_of(z, *MAIN) == before and history(z) == h0, "元に戻す 1 回でドラッグの分が全部戻る")
    reset_tools(z)


def check_bag_triple(z: Zigzagu, ctx: dict) -> None:
    z.call({"cmd": "setting", "key": "neighborView", "value": "off"})
    z.call({"cmd": "selectMap", "bank": 3, "map": 0})
    z.call({"cmd": "tab", "name": "map"})
    reset_tools(z)
    z.call({"cmd": "setField", "id": "map.autoMovement", "value": False})
    base = history(z)
    make_triple(z, 0x0E)
    for brush in (1, 3):
        for seed in range(1, 9):
            for by_key in (False, True):
                z.call({"cmd": "tool.set", "brushSize": brush, "brushShape": "square"})
                z.call({"cmd": "bag.set", "blocks": []})
                z.call({"cmd": "selectBlock", "block": 0x0D})
                z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": [3, 15]})
                after1 = cells_of(z, *MAIN)
                h1 = history(z)
                z.call({"cmd": "bag.set", "blocks": [0x0F, 0x10], "seed": seed, "weights": [9, 1]})
                z.call({"cmd": "selectBlock", "block": 0x0F})
                z.call({"cmd": "mouse", "target": "map", "action": "drag", "cell": [6, 6], "to": [16, 6], "steps": 10})
                after2 = cells_of(z, *MAIN)
                h2 = history(z)
                wrote = after2 != after1
                label = f"大きさ {brush}・種 {seed}・{'Ctrl+Z' if by_key else 'undo'}"
                check(h2 == h1 + (1 if wrote else 0), f"トリプルレイヤーの次の番号の袋: 書いたら履歴 +1、書かなければ +0（{label}、+{h2 - h1}）")
                if wrote:
                    z.call({"cmd": "key", "key": "z", "ctrl": True} if by_key else {"cmd": "undo"})
                    check(cells_of(z, *MAIN) == after1 and history(z) == h1, f"元に戻す 1 回で、そのドラッグの分だけ戻り、前のクリックは残る（{label}）")
                while history(z) > base + 1:
                    z.call({"cmd": "undo"})
    z.call({"cmd": "undo"})
    check(history(z) == base, "トリプルレイヤーにした操作も戻せる")
    reset_tools(z)


def check_wait_undo(z: Zigzagu, ctx: dict) -> None:
    """隣のマップの読み込みを待っている間の元に戻す。読み込みは `paint.loadDelay` で 400ms 長くする。"""

    def reopen() -> list[tuple[int, int]]:
        # ROM を開き直して、隣のマップを「まだ編集用に読み込んでいない」状態にする
        while z.call({"cmd": "state"})["canUndo"]:
            z.call({"cmd": "undo"})
        z.call({"cmd": "open", "rom": ctx["rom"]})
        z.call({"cmd": "setting", "key": "neighborView", "value": "band"})
        z.call({"cmd": "selectMap", "bank": 3, "map": 0})
        z.call({"cmd": "tab", "name": "map"})
        st = z.call({"cmd": "neighbors.state", "wait": True})
        reset_tools(z)
        z.call({"cmd": "paint.loadDelay", "ms": 400})
        return [(n["bank"], n["map"]) for n in st["neighbors"]]

    ids = reopen()
    check(len(ids) >= 2, f"3.0 に隣のマップが 2 枚以上ある（{ids}）")
    info = z.call({"cmd": "cells"})
    w, h = info["width"], info["height"]
    snap = lambda: [cells_of(z, *MAIN)] + [cells_of(z, b, m) for b, m in ids]  # noqa: E731
    for how in ("undo", "Ctrl+Z"):
        ids = reopen()
        z.call({"cmd": "selectBlock", "block": 0x0D})
        z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": [15, 15]})
        after1 = snap()
        h1 = history(z)
        z.call({"cmd": "tool.set", "brushSize": 9})
        z.call({"cmd": "selectBlock", "block": 0x0F})
        z.call({"cmd": "mouse", "target": "map", "action": "down", "cell": [5, 0]})
        waiting = z.call({"cmd": "paint.loadDelay"})["pending"]
        # ボタンを押したまま元に戻す
        z.call({"cmd": "undo"} if how == "undo" else {"cmd": "key", "key": "z", "ctrl": True})
        z.call({"cmd": "mouse", "target": "map", "action": "up", "cell": [5, 0]})
        check(waiting, f"押した時点では隣のマップの読み込みを待っている（{how}）")
        check(snap() == after1 and history(z) == h1, f"読み込みを待っている間の元に戻す（{how}）: 描いた分が戻り、前の操作は残る")
    # 離したあと、続けて 2 回元に戻すと、描いた分・前の操作の順に戻る。そのあとに描いたものは残る
    ids = reopen()
    base = snap()
    h0 = history(z)
    z.call({"cmd": "selectBlock", "block": 0x0D})
    z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": [15, 16]})
    z.call({"cmd": "tool.set", "brushSize": 9})
    z.call({"cmd": "selectBlock", "block": 0x0F})
    z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": [w - 3, h - 1]})
    z.call({"cmd": "key", "key": "z", "ctrl": True})
    z.call({"cmd": "key", "key": "z", "ctrl": True})
    z.call({"cmd": "tool.set", "brushSize": 1})
    z.call({"cmd": "selectBlock", "block": 0x11})
    z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": [2, 2]})
    end = snap()
    expect = [list(c) for c in base]
    expect[0][2 * w + 2] = (expect[0][2 * w + 2] & ~0x3FF) | 0x11
    check(end == expect and history(z) == h0 + 1, "続けて 2 回元に戻すと描いた分と前の操作が戻り、そのあとに描いたものは残る（順は入れ替わらない）")
    z.call({"cmd": "paint.loadDelay", "ms": 0})
    while z.call({"cmd": "state"})["canUndo"]:
        z.call({"cmd": "undo"})
    z.call({"cmd": "open", "rom": ctx["rom"]})
    z.call({"cmd": "selectMap", "bank": 3, "map": 0})
    z.call({"cmd": "tab", "name": "map"})
    reset_tools(z)


def check_press_undo(z: Zigzagu, ctx: dict) -> None:
    """押している間・待っている間の元に戻す・やり直すと、ダブルクリックで開くときの取り消し（PR #576 の見直しの special.py から）。"""
    delay = 600

    def reopen(ms: int) -> list[tuple[int, int]]:
        while z.call({"cmd": "state"})["canUndo"]:
            z.call({"cmd": "undo"})
        z.call({"cmd": "paint.loadDelay", "ms": 0})
        z.call({"cmd": "open", "rom": ctx["rom"]})
        z.call({"cmd": "setting", "key": "neighborView", "value": "band"})
        z.call({"cmd": "selectMap", "bank": 3, "map": 0})
        z.call({"cmd": "tab", "name": "map"})
        st = z.call({"cmd": "neighbors.state", "wait": True})
        reset_tools(z)
        z.call({"cmd": "paint.loadDelay", "ms": ms})
        return [(n["bank"], n["map"]) for n in st["neighbors"]]

    def settle() -> None:
        for _ in range(200):
            if not z.call({"cmd": "paint.loadDelay"})["pending"]:
                return
            time.sleep(0.05)
        raise RuntimeError("読み込みの待ちが終わらない")

    ids = reopen(0)
    info = z.call({"cmd": "cells"})
    w, h = info["width"], info["height"]
    side = z.call({"cmd": "neighbors.state"})["neighbors"][0].get("side")
    edge = {"up": [w // 2, 0], "down": [w // 2, h - 1], "left": [0, h // 2], "right": [w - 1, h // 2]}.get(side, [w // 2, 0])
    along = side in ("up", "down", None)
    step = lambda i: [edge[0] + i, edge[1]] if along else [edge[0], edge[1] + i]  # noqa: E731
    snap = lambda: [cells_of(z, *MAIN)] + [cells_of(z, b, m) for b, m in ids]  # noqa: E731

    # S1: 読み込みを待っている間に、押したまま元に戻す。そのまま描き続けて離す
    for how in ("Ctrl+Z", "undo"):
        ids = reopen(delay)
        z.call({"cmd": "selectBlock", "block": 0x0D})
        z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": [w // 2, h // 2]})
        s1, h1 = snap(), history(z)
        z.call({"cmd": "tool.set", "brushSize": 9, "brushShape": "circle"})
        z.call({"cmd": "selectBlock", "block": 0x02})
        z.call({"cmd": "mouse", "target": "map", "action": "down", "cell": edge})
        z.call({"cmd": "key", "key": "z", "ctrl": True} if how == "Ctrl+Z" else {"cmd": "undo"})
        for i in range(1, 5):
            z.call({"cmd": "mouse", "target": "map", "action": "move", "cell": step(i)})
        z.call({"cmd": "mouse", "target": "map", "action": "up", "cell": step(4)})
        settle()
        z.call({"cmd": "undo"})
        check(snap() == s1 and history(z) == h1, f"押したまま元に戻した（{how}）あとの続きは 1 件、元に戻す 1 回で押す前（前のクリックは残る）")
        z.call({"cmd": "undo"})
        check(history(z) == h1 - 1, f"前のクリックも 1 回で戻る（{how}）")

    # S2: 待っている間に押したまま Ctrl+Z・Ctrl+Y、続けて描いて離す → 全体で 1 件
    ids = reopen(delay)
    z.call({"cmd": "selectBlock", "block": 0x0D})
    z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": [w // 2, h // 2]})
    s1, h1 = snap(), history(z)
    z.call({"cmd": "tool.set", "brushSize": 7, "brushShape": "square"})
    z.call({"cmd": "selectBlock", "block": 0x02})
    z.call({"cmd": "mouse", "target": "map", "action": "down", "cell": edge})
    z.call({"cmd": "key", "key": "z", "ctrl": True})
    z.call({"cmd": "key", "key": "y", "ctrl": True})
    for i in range(1, 4):
        z.call({"cmd": "mouse", "target": "map", "action": "move", "cell": step(i)})
    z.call({"cmd": "mouse", "target": "map", "action": "up", "cell": step(3)})
    settle()
    s2, h2 = snap(), history(z)
    check(h2 == h1 + 1, f"待っている間に押したまま Ctrl+Z・Ctrl+Y のあとも 1 件（{h1}->{h2}）")
    z.call({"cmd": "undo"})
    check(snap() == s1, "元に戻す 1 回で押す前（隣のマップも）")
    z.call({"cmd": "redo"})
    check(snap() == s2, "やり直すで戻る")

    # S3: 離したあと、待っている間に Ctrl+Z を 3 回、Ctrl+Y を 1 回 → 順は入れ替わらない
    ids = reopen(delay)
    z.call({"cmd": "selectBlock", "block": 0x0D})
    z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": [2, 2] if edge == [1, 1] else [1, 1]})
    sa = snap()
    z.call({"cmd": "selectBlock", "block": 0x10})
    z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": [w // 2, h // 2]})
    sb = snap()
    z.call({"cmd": "tool.set", "brushSize": 9, "brushShape": "square"})
    z.call({"cmd": "selectBlock", "block": 0x02})
    z.call({"cmd": "mouse", "target": "map", "action": "drag", "cell": edge, "to": step(3), "steps": 3})
    for _ in range(3):
        z.call({"cmd": "key", "key": "z", "ctrl": True})
    z.call({"cmd": "key", "key": "y", "ctrl": True})
    settle()
    check(snap() == sa, "待っている間の Ctrl+Z 3 回・Ctrl+Y 1 回で、最初のクリックのあとの状態")
    z.call({"cmd": "redo"})
    check(snap() == sb, "もう 1 回やり直すと 2 つ目のクリックのあと")

    # S4: 待ちのないときに、押している間に Ctrl+Z、続けて描いて離す
    ids = reopen(0)
    z.call({"cmd": "selectBlock", "block": 0x0D})
    z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": [w // 2, h // 2]})
    s1, h1 = snap(), history(z)
    z.call({"cmd": "tool.set", "brushSize": 3})
    z.call({"cmd": "selectBlock", "block": 0x02})
    z.call({"cmd": "mouse", "target": "map", "action": "down", "cell": [3, 3]})
    z.call({"cmd": "mouse", "target": "map", "action": "move", "cell": [4, 3]})
    z.call({"cmd": "key", "key": "z", "ctrl": True})
    z.call({"cmd": "mouse", "target": "map", "action": "move", "cell": [8, 3]})
    z.call({"cmd": "mouse", "target": "map", "action": "up", "cell": [8, 3]})
    h2 = history(z)
    z.call({"cmd": "undo"})
    check(snap() == s1 and history(z) == h1, f"押している間の Ctrl+Z のあとの続きは 1 件（{h1}->{h2}）、元に戻す 1 回で押す前")

    # S5: 袋（使っていないブロック＋自動で選ぶ）で隣の帯の上をダブルクリック → 開いたとき、描いた分は残らない
    ids = reopen(0)
    z.call({"cmd": "setField", "id": "map.autoMovement", "value": True})
    z.call({"cmd": "selectBlock", "block": 0x0D})
    z.call({"cmd": "mouse", "target": "map", "action": "click", "cell": [w // 2, h // 2]})
    s1, h1 = snap(), history(z)
    z.call({"cmd": "tool.set", "brushSize": 5, "brushShape": "square"})
    z.call({"cmd": "bag.set", "blocks": [0x01] + ctx["unused"][:2], "seed": 99})
    z.call({"cmd": "selectBlock", "block": 0x01})
    band = {"up": [edge[0], -2], "down": [edge[0], h + 1], "left": [-2, edge[1]], "right": [w + 1, edge[1]]}.get(side, [edge[0], -2])
    z.call({"cmd": "mouse", "target": "map", "action": "dblclick", "cell": band})
    time.sleep(1.0)
    st = z.call({"cmd": "state"})
    check(st["history"] == h1, f"袋で隣の帯をダブルクリックして開いたあと、描いた分は履歴に残らない（{h1}->{st['history']}）")
    check(snap() == s1, "主マップと隣のマップの配置はダブルクリックの前と同じ")
    reopen(0)


# ---- 乱数の試験 ----


class Fuzz:
    def __init__(self, z: Zigzagu, rng: random.Random, ctx: dict):
        self.z = z
        self.rng = rng
        self.ctx = ctx
        self.band = False
        self.ids: list[tuple[int, int]] = []
        self.size = (0, 0)
        self.counts: dict[str, int] = {}

    def set_band(self, on: bool) -> None:
        z = self.z
        z.call({"cmd": "setting", "key": "neighborView", "value": "band" if on else "off"})
        z.call({"cmd": "selectMap", "bank": 3, "map": 1})
        z.call({"cmd": "selectMap", "bank": 3, "map": 0})
        st = z.call({"cmd": "neighbors.state", "wait": True})
        self.band = on
        self.ids = [(n["bank"], n["map"]) for n in st["neighbors"]] if on else []
        info = z.call({"cmd": "cells"})
        self.size = (info["width"], info["height"])

    def snapshot(self) -> list[list[int]]:
        return [cells_of(self.z, *MAIN)] + [cells_of(self.z, b, m) for b, m in self.ids]

    def cell(self) -> list[int]:
        w, h = self.size
        r = self.rng
        if self.band and r.random() < 0.3:
            return [r.randint(-4, w + 3), r.randint(-4, h + 3)]
        return [r.randint(0, w - 1), r.randint(0, h - 1)]

    def near(self, c: list[int]) -> list[int]:
        r = self.rng
        return [c[0] + r.randint(-8, 8), c[1] + r.randint(-6, 6)]

    def pick_block(self) -> int:
        r = self.rng
        pool = [0x01, 0x02, 0x0D, 0x0F, 0x10, 0x11, 0x12B, 0x1C] + self.ctx["unused"] + [0x0E]
        return r.choice(pool)

    def press(self, target: str, start: list[int], end: list[int] | None, **mods) -> None:
        z = self.z
        if end is None or end == start:
            z.call({"cmd": "mouse", "target": target, "action": "click", "cell": start, **mods})
        else:
            z.call({"cmd": "mouse", "target": target, "action": "drag", "cell": start, "to": end, "steps": self.rng.randint(1, 12), **mods})

    def prepare(self) -> tuple[str, dict]:
        """道具を決めて、押し方を返す（target・始め・終わり・修飾キー）。"""
        z, r = self.z, self.rng
        reset_tools(z)
        z.call({"cmd": "tab", "name": "map"})
        auto = r.random() < 0.6
        z.call({"cmd": "setField", "id": "map.autoMovement", "value": auto})
        # 落ちたときにログだけで分かるように、この押下の設定を覚えて label に出す
        self.setup: dict = {"帯": self.band, "自動で選ぶ": auto}
        kind = r.choices(
            ["pencil", "brush", "bag", "stamp", "smartPath", "autopen", "fill", "rect", "swap", "shift", "select", "movement"],
            weights=[2, 4, 6, 1, 2, 2, 1, 1, 1, 1, 1, 2],
        )[0]
        start = self.cell()
        end = self.near(start) if r.random() < 0.85 else None
        spec: dict = {"target": "map", "start": start, "end": end, "mods": {}}
        if kind in ("brush", "bag"):
            size, shape = r.randint(1, 9), r.choice(["square", "circle"])
            z.call({"cmd": "tool.set", "brushSize": size, "brushShape": shape})
            self.setup["ブラシ"] = f"{size}{shape}"
        if kind == "bag":
            blocks = r.sample([0x01, 0x02, 0x0D, 0x0F, 0x10, 0x11, 0x0E] + self.ctx["unused"], r.randint(2, 4))
            bag = {"blocks": blocks, "seed": r.randint(1, 10**6), "weights": [r.randint(1, 9) for _ in blocks]}
            z.call({"cmd": "bag.set", **bag})
            self.setup["袋"] = {"blocks": [hex(b) for b in blocks], "seed": bag["seed"], "weights": bag["weights"]}
            z.call({"cmd": "selectBlock", "block": blocks[0]})
        elif kind == "stamp":
            z.call({"cmd": "selectBlock", "blocks": [self.pick_block() for _ in range(4)], "width": 2})
        elif kind == "smartPath":
            z.call({"cmd": "selectBlock", "blocks": POND, "width": 3})
            z.call({"cmd": "tool.set", "smartPath": True})
        elif kind == "autopen":
            size, block = r.choice([1, 2, 3, 5]), r.choice([0x12B, 0x1C])
            z.call({"cmd": "autopen.set", "active": True, "size": size})
            z.call({"cmd": "selectBlock", "block": block})
            self.setup["オートペン"] = f"{size} {hex(block)}"
        elif kind == "fill":
            z.call({"cmd": "tool.set", "tool": "fill"})
            z.call({"cmd": "selectBlock", "block": self.pick_block()})
            spec["end"] = None
            spec["mods"] = {"ctrl": r.random() < 0.3}
        elif kind == "rect":
            z.call({"cmd": "selectBlock", "block": self.pick_block()})
            spec["mods"] = {"ctrl": True}
            spec["end"] = spec["end"] or self.near(start)
        elif kind == "swap":
            spec["mods"] = {"alt": True}
            spec["end"] = spec["end"] or self.near(start)
        elif kind == "shift":
            z.call({"cmd": "tool.set", "tool": "shift"})
            spec["end"] = spec["end"] or self.near(start)
        elif kind == "select":
            z.call({"cmd": "tool.set", "tool": "select"})
            z.call({"cmd": "selectBlock", "block": self.pick_block()})
        elif kind == "movement":
            z.call({"cmd": "tab", "name": "movement"})
            size, shape, value = r.randint(1, 9), r.choice(["square", "circle"]), r.choice([0x00, 0x01, 0x0C, 0x04])
            z.call({"cmd": "tool.set", "brushSize": size, "brushShape": shape})
            spec["target"] = "movement"
            z.call({"cmd": "selectMovement", "value": value})
            self.setup["ブラシ"] = f"{size}{shape}"
            self.setup["移動許可"] = hex(value)
        else:
            z.call({"cmd": "selectBlock", "block": self.pick_block()})
        return kind, spec

    def one_press(self, kind: str, target: str, start: list[int], end: list[int] | None, mods: dict, n: int) -> None:
        z = self.z
        before = self.snapshot()
        h0 = history(z)
        self.press(target, start, end, **mods)
        after = self.snapshot()
        h1 = history(z)
        label = f"#{n} {kind} {start}->{end} {mods} {getattr(self, 'setup', {})}"
        if after == before:
            # 同じ値を書いた（塗りつぶしで同じブロック・同じ移動許可など）ときは、履歴 +1 でもよい（今までどおり）
            if h1 == h0 + 1:
                z.call({"cmd": "undo"})
                if self.snapshot() != before or history(z) != h0:
                    check(False, f"{label}: 同じ値を書いた押下の元に戻すで、前の操作まで戻った")
            elif h1 != h0:
                check(False, f"{label}: 何も変えないのに履歴 +{h1 - h0}")
            return
        self.counts[kind] = self.counts.get(kind, 0) + 1
        if h1 != h0 + 1:
            check(False, f"{label}: 1 回の押下で履歴 +{h1 - h0}")
            while history(z) > h0:
                z.call({"cmd": "undo"})
            return
        if n % 5 == 0:
            z.call({"cmd": "key", "key": "z", "ctrl": True})
        else:
            z.call({"cmd": "undo"})
        undone = self.snapshot()
        if undone != before or history(z) != h0:
            check(False, f"{label}: 元に戻す 1 回で、その押下の分だけ戻らない（履歴 {history(z) - h0}）")
            return
        z.call({"cmd": "redo"})
        if self.snapshot() != after or history(z) != h1:
            check(False, f"{label}: やり直すで押下のあとに戻らない")
        self.ok += 1

    def run(self, trials: int) -> None:
        z, r = self.z, self.rng
        self.ok = 0
        n = 0
        for half, band in enumerate((False, True)):
            self.set_band(band)
            for _ in range(trials // 2):
                n += 1
                kind, spec = self.prepare()
                if kind == "select":
                    # 1 回目の押下で範囲を選び（履歴は増えない）、2 回目で範囲の中から動かす
                    a = spec["start"]
                    b = spec["end"] or self.near(a)
                    self.one_press("select(選ぶ)", spec["target"], a, b, {}, n)
                    rect = z.call({"cmd": "select.state"}).get("rect")
                    if rect:
                        inside = [rect[0] + r.randrange(rect[2]), rect[1] + r.randrange(rect[3])]
                        self.one_press("select(動かす)", spec["target"], inside, self.near(inside), {}, n)
                    z.call({"cmd": "key", "key": "Escape"})
                else:
                    self.one_press(kind, spec["target"], spec["start"], spec["end"], spec["mods"], n)
                # ときどき溜まった変更を戻して、マップが埋まりすぎないようにする
                if n % 40 == 0:
                    while history(z) > self.ctx["base"]:
                        z.call({"cmd": "undo"})
        reset_tools(z)
        print(f"道具ごとの書いた押下の数: {self.counts}", flush=True)


def check_fuzz(z: Zigzagu, ctx: dict) -> None:
    z.call({"cmd": "selectMap", "bank": 3, "map": 0})
    z.call({"cmd": "tab", "name": "map"})
    if z.call({"cmd": "blockInfo", "block": 0x0E})["attribute"] >> 28 != 3:
        make_triple(z, 0x0E)
    ctx["base"] = history(z)
    f = Fuzz(z, random.Random(ctx["seed"]), ctx)
    bad = len(failures)
    f.run(ctx["trials"])
    check(len(failures) == bad, f"乱数の試験（種 {ctx['seed']}、{ctx['trials']} 回、書いた押下 {f.ok} 回）: 1 回の押下 = 履歴 +1、元に戻す 1 回でその分だけ戻り、やり直すで戻る")
    check(f.ok >= ctx["trials"] // 2, f"書いた押下が半分以上ある（{f.ok}）")


CHECKS = {
    "bagUnused": check_bag_unused,
    "bagTriple": check_bag_triple,
    "waitUndo": check_wait_undo,
    "pressUndo": check_press_undo,
    "fuzz": check_fuzz,
}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rom", required=True)
    ap.add_argument("--exe")
    ap.add_argument("--seed", type=int, default=574)
    ap.add_argument("--trials", type=int, default=240)
    ap.add_argument("--only", nargs="*")
    args = ap.parse_args()
    names = args.only or list(CHECKS)
    profile = tempfile.mkdtemp(prefix="zzm-press-")
    with Zigzagu(pathlib.Path(args.exe) if args.exe else None, profile=profile, extra=["--mute-audio"]) as z:
        z.call({"cmd": "resize", "width": 1280, "height": 900})
        z.call({"cmd": "open", "rom": args.rom})
        z.call({"cmd": "selectMap", "bank": 3, "map": 0})
        z.call({"cmd": "tab", "name": "map"})
        ctx = {"seed": args.seed, "trials": args.trials, "unused": unused_blocks(z, 4), "rom": args.rom}
        print(f"使っていないブロック: {[hex(b) for b in ctx['unused']]}", flush=True)
        for name in names:
            print(f"== {name} ==", flush=True)
            try:
                CHECKS[name](z, ctx)
            except Exception as e:  # noqa: BLE001
                check(False, f"{name} の途中でエラー: {e}")
    print(f"\n失敗 {len(failures)} 件" if failures else "\nすべて OK")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
