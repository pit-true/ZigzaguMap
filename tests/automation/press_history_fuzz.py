"""1 回の押下が履歴 1 件になること（#574）の、もう 1 つの乱数の試験（PR #576 の見直しで書いたもの。press_history_check.py の fuzz とは別の作り）。

  python tests/automation/press_history_fuzz.py --rom <素の BPRJ のコピー> [--exe <zigzagumap.exe>] [--log <ログ>]
      [--seed N] [--trials N] [--project <フォルダ>] [--maps 3.0,3.1] [--replay <json>]

- 起動は --automation・--profile（一時フォルダ）。ROM には書き込まない（--project のときも出力しない）。
- 失敗が 1 件でもあれば終了コード 1。失敗の手順は <ログ>.fails.json に残る（ログを指定したとき）。

press_history_check.py の fuzz との違い:
- 押し方は「クリック」「まっすぐのドラッグ」に加えて、down → ランダムな道すじの move → up（曲がる・戻る・同じマスを 2 回通る・
  帯の上や外へ出る）を使う。押下の途中で Shift（直線）も混ぜる。
- いくつかのマップを渡り歩く（隣の帯のオン・オフも途中で変える）。
- 押すたびに: 履歴 +1（変わらなければ +0 か、同じ値を書いた +1）。undo 1 回で押す前と同じ配置（主と隣）・同じ絵、redo で押したあとと同じ配置・同じ絵。
- ときどき、続けて k 回（2〜5）元に戻して、それぞれの段で前の押下のあとの配置に一致すること（前の操作にまとめていない）、
  そのあと k 回やり直して最後の配置に戻ることを見る。
- ときどき、マップを切り替えて戻し、作り直した絵と、元に戻す・やり直すで直した絵が同じかを見る。
- 失敗したら、その試行の手順（道具の設定と押し方）を JSON で残す（--replay で 1 つだけ流せる）。
"""
from __future__ import annotations

import argparse, hashlib, json, pathlib, random, sys, tempfile, time, traceback

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from zz import Zigzagu, AppError  # noqa: E402

PRIMARY = 0x08298B44
POND = [0x120, 0x123, 0x121, 0x12A, 0x12B, 0x12C, 0x132, 0x133, 0x134]

ap = argparse.ArgumentParser()
ap.add_argument("--exe")
ap.add_argument("--log")
ap.add_argument("--seed", type=int, default=20261202)
ap.add_argument("--trials", type=int, default=320)
ap.add_argument("--project")
ap.add_argument("--rom", required=True)
ap.add_argument("--maps", default="3.0,3.1,3.19,3.20,1.0")
ap.add_argument("--replay")
ap.add_argument("--noimage", action="store_true")
ap.add_argument("--bandprob", type=float, default=0.55)
ap.add_argument("--spill", type=float, default=0.35)
ap.add_argument("--big", action="store_true")
args = ap.parse_args()

logf = open(args.log, "w", encoding="utf-8") if args.log else None
fails: list[dict] = []


def p(*a):
    s = " ".join(str(x) for x in a)
    print(s, flush=True)
    if logf:
        logf.write(s + "\n")
        logf.flush()


class Run:
    def __init__(self, z: Zigzagu, rng: random.Random):
        self.z, self.rng = z, rng
        self.band = False
        self.cur = (3, 0)
        self.ids: list[tuple[int, int]] = []
        self.w = self.h = 0
        self.tab = "map"
        self.stack: list[dict] = []  # 押下ごとの {state, img} （今のマップ・帯の設定のまま積んだものだけ）
        self.counts: dict[str, int] = {}
        self.wrote = 0
        self.same = 0
        self.multi = 0
        self.fresh = 0

    # ---- 見る ----
    def call(self, o, **kw):
        return self.z.call(o, **kw)

    def hist(self) -> int:
        return self.call({"cmd": "state"})["history"]

    def snap(self):
        out = [self.call({"cmd": "cells"})["cells"]]
        for b, m in self.ids:
            out.append(self.call({"cmd": "cells", "bank": b, "map": m})["cells"])
        return out

    def img(self):
        if args.noimage:
            return None
        self.call({"cmd": "mouse", "target": self.tab, "action": "hover", "px": [-40, -40]})
        r = self.call({"cmd": "canvasPng", "target": self.tab})
        data = r if isinstance(r, str) else r.get("png") or json.dumps(r)
        return hashlib.sha1(data.encode() if isinstance(data, str) else data).hexdigest()

    # ---- 場所 ----
    def goto(self, mapid, band):
        z = self.z
        self.call({"cmd": "setting", "key": "neighborView", "value": "band" if band else "off"})
        other = (3, 1) if mapid != (3, 1) else (3, 0)
        self.call({"cmd": "selectMap", "bank": other[0], "map": other[1]})
        self.call({"cmd": "selectMap", "bank": mapid[0], "map": mapid[1]})
        self.call({"cmd": "tab", "name": "map"}); self.tab = "map"
        st = self.call({"cmd": "neighbors.state", "wait": True})
        self.ids = [(n["bank"], n["map"]) for n in st.get("neighbors", [])] if band else []
        c = self.call({"cmd": "cells"})
        self.w, self.h = c["width"], c["height"]
        self.cur, self.band = mapid, band
        self.stack = []

    # ---- 道具 ----
    def reset_tools(self):
        self.call({"cmd": "tool.set", "tool": "pencil", "smartPath": False, "brushSize": 1, "brushShape": "square"})
        self.call({"cmd": "bag.set", "blocks": []})
        self.call({"cmd": "autopen.set", "active": False})

    def rcell(self, spill=None):
        spill = args.spill if spill is None else spill
        r = self.rng
        if r.random() < 0.25:  # 端
            x = r.choice([0, self.w - 1, r.randint(0, self.w - 1)])
            y = r.choice([0, self.h - 1]) if x not in (0, self.w - 1) else r.randint(0, self.h - 1)
            return [x, y]
        if self.band and r.random() < spill:
            return [r.randint(-6, self.w + 5), r.randint(-6, self.h + 5)]
        return [r.randint(0, self.w - 1), r.randint(0, self.h - 1)]

    def path(self, start):
        r = self.rng
        n = r.randint(1, 14)
        pts = [start]
        x, y = start
        for _ in range(n):
            mode = r.random()
            if mode < 0.15 and len(pts) > 2:
                x, y = pts[r.randrange(len(pts))]  # 通ったマスに戻る
            else:
                x += r.randint(-4, 4); y += r.randint(-3, 3)
            lo = -6 if self.band else -2
            x = max(lo, min(self.w + 5, x)); y = max(lo, min(self.h + 5, y))
            pts.append([x, y])
        return pts

    def plan(self, unused):
        r = self.rng
        kind = r.choices(["pencil", "brush", "bag", "bagUnused", "bagTriple", "stamp", "smartPath", "autopen", "fill", "rect", "shift", "select", "movement"],
                         weights=[2, 4, 4, 4, 3, 1, 2, 3, 1, 1, 1, 1, 3])[0]
        start = self.rcell()
        g = r.random()
        gesture = "click" if g < 0.2 else ("drag" if g < 0.5 else "walk")
        spec = {"kind": kind, "auto": r.random() < 0.6, "start": start, "gesture": gesture,
                "end": [start[0] + r.randint(-10, 10), start[1] + r.randint(-8, 8)], "steps": r.randint(1, 15),
                "path": self.path(start), "shiftMid": r.random() < 0.1, "key": r.random() < 0.35,
                "size": r.randint(6, 9) if args.big else r.randint(1, 9), "shape": r.choice(["square", "circle"]), "mods": {}}
        if kind in ("bag", "bagUnused", "bagTriple"):
            pool = [0x01, 0x02, 0x0D, 0x10, 0x11, 0x1C]
            blocks = r.sample(pool, r.randint(1, 3))
            if kind == "bagUnused": blocks += r.sample(unused, r.randint(1, len(unused)))
            if kind == "bagTriple": blocks += [0x0F]
            r.shuffle(blocks)
            if len(blocks) < 2: blocks.append(0x02 if blocks[0] != 0x02 else 0x01)
            spec["bag"] = blocks; spec["weights"] = [r.randint(1, 9) for _ in blocks]; spec["bagSeed"] = r.randint(1, 10**6)
        elif kind == "stamp":
            spec["blocks"] = [r.choice([0x01, 0x02, 0x0D, 0x0F, 0x10, 0x11] + unused) for _ in range(6)]; spec["width"] = r.choice([2, 3])
        elif kind == "autopen":
            spec["penSize"] = r.choice([1, 2, 3, 5]); spec["block"] = r.choice([0x12B, 0x1C])
        elif kind == "movement":
            spec["mv"] = r.choice([0x00, 0x01, 0x0C, 0x04, 0x10])
        elif kind == "fill":
            spec["gesture"] = "click"; spec["mods"] = {"ctrl": r.random() < 0.3}; spec["block"] = r.choice([0x01, 0x02, 0x0D, 0x0F] + unused)
        elif kind == "rect":
            spec["gesture"] = "drag"; spec["mods"] = {"ctrl": True}; spec["block"] = r.choice([0x01, 0x02, 0x0D] + unused)
        elif kind == "shift":
            spec["gesture"] = "drag"
        elif kind == "select":
            spec["gesture"] = "select"
        else:
            spec["block"] = r.choice([0x01, 0x02, 0x0D, 0x0F, 0x10, 0x11, 0x1C] + unused)
        return spec

    def apply_tools(self, s):
        c = self.call
        self.reset_tools()
        c({"cmd": "setField", "id": "map.autoMovement", "value": s["auto"]})
        k = s["kind"]
        if k == "movement":
            c({"cmd": "tab", "name": "movement"}); self.tab = "movement"
            c({"cmd": "tool.set", "brushSize": s["size"], "brushShape": s["shape"]})
            c({"cmd": "selectMovement", "value": s["mv"]})
            return
        if self.tab != "map":
            c({"cmd": "tab", "name": "map"}); self.tab = "map"
        if k in ("brush", "bag", "bagUnused", "bagTriple"):
            c({"cmd": "tool.set", "brushSize": s["size"], "brushShape": s["shape"]})
        if "bag" in s:
            c({"cmd": "bag.set", "blocks": s["bag"], "seed": s["bagSeed"], "weights": s["weights"]})
            c({"cmd": "selectBlock", "block": s["bag"][0]})
        elif k == "stamp":
            c({"cmd": "selectBlock", "blocks": s["blocks"], "width": s["width"]})
        elif k == "smartPath":
            c({"cmd": "selectBlock", "blocks": POND, "width": 3}); c({"cmd": "tool.set", "smartPath": True})
        elif k == "autopen":
            c({"cmd": "autopen.set", "active": True, "size": s["penSize"]}); c({"cmd": "selectBlock", "block": s["block"]})
        elif k == "fill":
            c({"cmd": "tool.set", "tool": "fill"}); c({"cmd": "selectBlock", "block": s["block"]})
        elif k == "shift":
            c({"cmd": "tool.set", "tool": "shift"})
        elif k == "select":
            c({"cmd": "tool.set", "tool": "select"})
        elif "block" in s:
            c({"cmd": "selectBlock", "block": s["block"]})

    def gesture(self, s):
        c, t, m = self.call, self.tab, s["mods"]
        g = s["gesture"]
        if g == "click":
            c({"cmd": "mouse", "target": t, "action": "click", "cell": s["start"], **m})
        elif g == "drag":
            c({"cmd": "mouse", "target": t, "action": "drag", "cell": s["start"], "to": s["end"], "steps": s["steps"], **m})
        else:
            pts = s["path"]
            c({"cmd": "mouse", "target": t, "action": "down", "cell": pts[0], **m})
            for i, q in enumerate(pts[1:]):
                mm = dict(m)
                if s["shiftMid"] and i >= len(pts) // 2: mm["shift"] = True
                c({"cmd": "mouse", "target": t, "action": "move", "cell": q, **mm})
            c({"cmd": "mouse", "target": t, "action": "up", "cell": pts[-1], **m})

    # ---- 1 回 ----
    def fail(self, n, s, what, extra=None):
        rec = {"n": n, "what": what, "map": self.cur, "band": self.band, "spec": s, **(extra or {})}
        fails.append(rec)
        p("NG", json.dumps(rec, ensure_ascii=False))

    def undo(self, key):
        self.call({"cmd": "key", "key": "z", "ctrl": True} if key else {"cmd": "undo"})

    def redo(self, key):
        self.call({"cmd": "key", "key": "y", "ctrl": True} if key else {"cmd": "redo"})

    def one(self, n, s):
        if s["kind"] == "select":
            # 1 回目で範囲を選ぶ、2 回目で中から動かす
            self.apply_tools(s)
            self.call({"cmd": "mouse", "target": self.tab, "action": "drag", "cell": s["start"], "to": s["end"], "steps": 4})
            rect = self.call({"cmd": "select.state"}).get("rect")
            if not rect:
                return
            r = self.rng
            inside = [rect[0] + r.randrange(rect[2]), rect[1] + r.randrange(rect[3])]
            s = dict(s, gesture="drag", start=inside, end=[inside[0] + r.randint(-5, 5), inside[1] + r.randint(-4, 4)], steps=r.randint(1, 6), kind="select-move")
            return self.measure(n, s, prepared=True)
        return self.measure(n, s)

    def measure(self, n, s, prepared=False):
        if not prepared:
            self.apply_tools(s)
        before, h0, i0 = self.snap(), self.hist(), self.img()
        self.gesture(s)
        if s["kind"] == "select-move":
            self.call({"cmd": "key", "key": "Escape"})
        after, h1, i1 = self.snap(), self.hist(), self.img()
        if after == before:
            if h1 == h0:
                return
            if h1 == h0 + 1:
                self.same += 1
                self.undo(s["key"])
                if self.snap() != before or self.hist() != h0:
                    self.fail(n, s, "同じ値の押下を戻したら前の操作まで戻った")
                    return
                return
            self.fail(n, s, f"何も変えないのに履歴+{h1-h0}")
            while self.hist() > h0: self.undo(False)
            return
        self.wrote += 1
        self.counts[s["kind"]] = self.counts.get(s["kind"], 0) + 1
        if h1 != h0 + 1:
            self.fail(n, s, f"1 回の押下で履歴+{h1-h0}")
            while self.hist() > h0: self.undo(False)
            return
        self.undo(s["key"])
        u, hu, iu = self.snap(), self.hist(), self.img()
        if u != before or hu != h0:
            diffs = sum(a != b for x, y in zip(u, before) for a, b in zip(x, y))
            self.fail(n, s, f"undo 1 回で戻らない（残り {diffs} マス、履歴 {hu-h0}）")
            while self.hist() > h0: self.undo(False)
            self.stack = []
            return
        if iu != i0:
            self.fail(n, s, "undo のあとの絵が押す前と違う")
        self.redo(s["key"])
        rd, hr, ir = self.snap(), self.hist(), self.img()
        if rd != after or hr != h1:
            self.fail(n, s, "redo で押したあとに戻らない")
            return
        if ir != i1:
            self.fail(n, s, "redo のあとの絵が押したあとと違う")
        self.stack.append({"state": before, "img": i0, "tab": self.tab, "after": after, "h": h0, "n": n})

    def multi_undo(self, n):
        k = min(len(self.stack), self.rng.randint(2, 5))
        if k < 2:
            return
        self.multi += 1
        top = self.snap(); htop = self.hist(); itop = self.img()
        key = self.rng.random() < 0.5
        for j in range(1, k + 1):
            self.undo(key)
            e = self.stack[-j]
            st, h = self.snap(), self.hist()
            if st != e["state"] or h != e["h"]:
                self.fail(n, {"multi": k, "step": j, "from": e["n"]}, f"続けて元に戻す {j} 回目で、押下 #{e['n']} の前に一致しない（履歴 {h} 期待 {e['h']}）")
                self.stack = []
                return
        if self.stack[-k]["tab"] == self.tab and all(e["tab"] == self.tab for e in self.stack[-k:]) and self.img() != self.stack[-k]["img"]:
            self.fail(n, {"multi": k}, f"続けて {k} 回戻したあとの絵が違う")
        for j in range(k):
            self.redo(key)
        if self.snap() != top or self.hist() != htop:
            self.fail(n, {"multi": k}, f"{k} 回やり直して最後の配置に戻らない")
            self.stack = []
            return
        if self.img() != itop:
            self.fail(n, {"multi": k}, f"{k} 回やり直したあとの絵が違う")

    def fresh_check(self, n):
        if args.noimage:
            return
        self.fresh += 1
        tab = self.tab
        i_inc = self.img()
        other = (3, 1) if self.cur != (3, 1) else (3, 0)
        self.call({"cmd": "selectMap", "bank": other[0], "map": other[1]})
        self.call({"cmd": "selectMap", "bank": self.cur[0], "map": self.cur[1]})
        self.call({"cmd": "tab", "name": tab})
        if self.band: self.call({"cmd": "neighbors.state", "wait": True})
        i_new = self.img()
        if i_new != i_inc:
            self.fail(n, {"fresh": True, "tab": tab}, "元に戻す・やり直すで直した絵と、作り直した絵が違う")


def main():
    rng = random.Random(args.seed)
    prof = tempfile.mkdtemp(prefix="zzm-press-fuzz-")
    t0 = time.time()
    with Zigzagu(pathlib.Path(args.exe) if args.exe else None, profile=prof, extra=["--mute-audio"]) as z:
        p("pid", z.proc.pid, "exe", args.exe, "seed", args.seed)
        z.call({"cmd": "resize", "width": 1280, "height": 900})
        z.call({"cmd": "open", "rom": args.rom, **({"project": args.project} if args.project else {})}, timeout=300)
        for k in ("usageMarks", "showClones"):
            try: z.call({"cmd": "setting", "key": k, "value": False})
            except AppError: pass
        R = Run(z, rng)
        maps = [tuple(int(v) for v in m.split(".")) for m in args.maps.split(",")]
        R.goto(maps[0], False)
        unused = []
        for b in range(1, 0x60):
            if z.call({"cmd": "blockUsage", "block": b})["mostMovement"] is None:
                unused.append(b)
                if len(unused) == 3: break
        info = z.call({"cmd": "blockInfo", "block": 0x0E})
        if info["attribute"] >> 28 != 3 and not args.project:
            z.call({"cmd": "command", "name": "setBlock", "args": {"tileset": PRIMARY, "secondary": False, "block": 0x0E,
                                                                   "attribute": (info["attribute"] & 0x0FFFFFFF) | 0x30000000}})
        base = z.call({"cmd": "state"})["history"]
        p("unused", [hex(b) for b in unused], "base", base, "maps", maps)
        if args.replay:
            rec = json.loads(pathlib.Path(args.replay).read_text(encoding="utf-8"))
            R.goto(tuple(rec["map"]), rec["band"])
            for pre in rec.get("pre", []):
                R.apply_tools(pre); R.gesture(pre)
            R.one(0, rec["spec"])
            p("replay fails", len(fails))
            return 1 if fails else 0
        n = 0
        while n < args.trials:
            if n % 30 == 0:
                while z.call({"cmd": "state"})["history"] > base: z.call({"cmd": "undo"})
                R.goto(rng.choice(maps), rng.random() < args.bandprob)
                p(f"-- #{n} map {R.cur} band {R.band} neighbors {R.ids} size {R.w}x{R.h}")
            n += 1
            spec = R.plan(unused)
            try:
                R.one(n, spec)
            except Exception as e:  # noqa: BLE001
                R.fail(n, spec, f"例外 {e!r}", {"tb": traceback.format_exc()[-400:]})
                try: z.call({"cmd": "mouse", "target": R.tab, "action": "up", "cell": [0, 0]})
                except Exception: pass
            if rng.random() < 0.12: R.multi_undo(n)
            if rng.random() < 0.05: R.fresh_check(n)
            if n % 25 == 0:
                p(f"#{n} wrote {R.wrote} same {R.same} multi {R.multi} fresh {R.fresh} fails {len(fails)} {int(time.time()-t0)}s")
        R.reset_tools()
        p("kinds", R.counts)
        p(f"done trials {n} wrote {R.wrote} same {R.same} multi {R.multi} fresh {R.fresh} fails {len(fails)} {int(time.time()-t0)}s")
    if args.log:
        with open(args.log + ".fails.json", "w", encoding="utf-8") as f:
            json.dump(fails, f, ensure_ascii=False, indent=1)
    p(f"\n失敗 {len(fails)} 件" if fails else "\nすべて OK")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
