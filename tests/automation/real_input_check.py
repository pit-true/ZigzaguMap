"""本物のマウスとキーの入力で、フォーカスとショートカットを確かめる（#573）。

  python tests/automation/real_input_check.py --rom <素の BPRJ のコピー> [--exe <zigzagumap.exe>] [--cdp-port <番号>] [--work <作業フォルダ>]

- exe を WebView2 の remote debugging（DevTools のプロトコル、CDP）付きで起動し、`Input.dispatchMouseEvent`・
  `Input.dispatchKeyEvent` で本物と同じ入力を送る（自動操作の `mouse`・`key` は合成のイベントなので、
  押した場所へフォーカスが移る・プルダウンの項目が変わる、といったブラウザの動きを確かめられない）。
- 外の Python の部品は使わない（WebSocket は下の `WebSocket` で最小限だけ書いた）。
- CDP のポートは `--cdp-port`（既定は ZZM_PORTS の範囲の最後の番号。自動操作のポートはこの番号を避けて選ぶ）。WebView2 のデータは `--work` の下の wv2。
- 見ること:
  - ブラシの大きさのプルダウンをクリックで開いて矢印と Enter で選ぶ → マップをクリックで塗る → Ctrl+Z で戻る → Ctrl+Y でまた塗られる。
    開いて Esc で閉じただけ、形のプルダウン、スマートパスのチェックをクリックしたあとも同じ。
  - プルダウンにフォーカスがあるとき、矢印キーは今までどおりプルダウンの項目を動かし、N は道具を変えない。
  - 文字の入力欄の中の Ctrl+Z はマップを戻さない。
  - Alt を単独で押したあと: マップをクリックして塗り、Ctrl+Z で戻る（メニューが開かない）。
  - 左を押したまま右を押し、左・右の順に離したあと、ボタンを押さずに動かしても描かれない。
  - Alt を単独で押したあとマップをクリックすると、メニューのキー操作の状態が解け、修飾なしの B が道具の切り替えになる。
    Alt+ドラッグ（入れ替え）のあとに Alt を離しても、メニューはキー操作の状態にならない。
  - 透明度の小さなウィンドウのスライダーをクリックで使ったあとも、マップをクリックすれば Ctrl+Z・Ctrl+Y が効く。
  - Ctrl+ドラッグの矩形塗りの途中で pointercancel・lostpointercapture が来たら、取りやめになる（マップも履歴も変わらない）。
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import pathlib
import shutil
import socket
import struct
import sys
import tempfile
import time
import urllib.parse
import urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import zz  # noqa: E402
from zz import PORTS, Zigzagu  # noqa: E402

failures: list[str] = []
BLOCK = 0x0D


def check(cond: bool, what: str) -> None:
    print(("OK   " if cond else "失敗 ") + what, flush=True)
    if not cond:
        failures.append(what)


class WebSocket:
    """CDP に使う分だけの WebSocket（テキストの送受信。RFC 6455 の最小限）。"""

    def __init__(self, url: str, timeout: float = 30):
        u = urllib.parse.urlparse(url)
        self.sock = socket.create_connection((u.hostname, u.port or 80), timeout=timeout)
        key = base64.b64encode(os.urandom(16)).decode()
        path = u.path + (f"?{u.query}" if u.query else "")
        req = (f"GET {path} HTTP/1.1\r\nHost: {u.hostname}:{u.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
               f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n")
        self.sock.sendall(req.encode())
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = self.sock.recv(1)
            if not chunk:
                raise RuntimeError("WebSocket の接続が切れました")
            head += chunk
        if b" 101 " not in head.split(b"\r\n", 1)[0]:
            raise RuntimeError(f"WebSocket に切り替わりません: {head[:80]!r}")

    def _read(self, n: int) -> bytes:
        buf = b""
        while len(buf) < n:
            chunk = self.sock.recv(n - len(buf))
            if not chunk:
                raise RuntimeError("WebSocket の接続が切れました")
            buf += chunk
        return buf

    def send(self, text: str) -> None:
        data = text.encode("utf-8")
        head = bytes([0x81])
        n = len(data)
        if n < 126:
            head += bytes([0x80 | n])
        elif n < 65536:
            head += bytes([0x80 | 126]) + struct.pack(">H", n)
        else:
            head += bytes([0x80 | 127]) + struct.pack(">Q", n)
        mask = os.urandom(4)
        self.sock.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def recv(self) -> str:
        parts = b""
        while True:
            b0, b1 = self._read(2)
            op = b0 & 0x0F
            n = b1 & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._read(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._read(8))[0]
            mask = self._read(4) if b1 & 0x80 else None
            data = self._read(n)
            if mask:
                data = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
            if op == 0x9:  # ping
                self._control(0xA, data)
                continue
            if op == 0x8:
                raise RuntimeError("WebSocket が閉じられました")
            if op in (0x1, 0x2, 0x0):
                parts += data
                if b0 & 0x80:
                    return parts.decode("utf-8")

    def _control(self, op: int, data: bytes) -> None:
        mask = os.urandom(4)
        self.sock.sendall(bytes([0x80 | op, 0x80 | len(data)]) + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def close(self) -> None:
        try:
            self._control(0x8, b"")
        except OSError:
            pass
        self.sock.close()


class Cdp:
    """DevTools のプロトコルで、ページへ本物と同じ入力を送る。"""

    def __init__(self, url: str):
        self.ws = WebSocket(url)
        self.n = 0
        self.buttons = 0

    def send(self, method: str, **params):
        self.n += 1
        mid = self.n
        self.ws.send(json.dumps({"id": mid, "method": method, "params": params}))
        while True:
            m = json.loads(self.ws.recv())
            if m.get("id") == mid:
                if "error" in m:
                    raise RuntimeError(m["error"])
                return m.get("result")

    def js(self, expr: str):
        return self.send("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True)["result"].get("value")

    def mouse(self, kind: str, x: float, y: float, button: str = "none", click: int = 0, modifiers: int = 0) -> None:
        bit = {"left": 1, "right": 2, "middle": 4}.get(button, 0)
        if kind == "mousePressed":
            self.buttons |= bit
        elif kind == "mouseReleased":
            self.buttons &= ~bit
        self.send("Input.dispatchMouseEvent", type=kind, x=x, y=y, button=button, buttons=self.buttons, clickCount=click, modifiers=modifiers)

    def modifier(self, kind: str, name: str) -> None:
        """修飾キーだけを押す・離す（kind は rawKeyDown か keyUp）。"""
        code, vk, bit = {"Alt": ("AltLeft", 18, 1), "Control": ("ControlLeft", 17, 2)}[name]
        self.send("Input.dispatchKeyEvent", type=kind, key=name, code=code, windowsVirtualKeyCode=vk, nativeVirtualKeyCode=vk,
                  modifiers=bit if kind == "rawKeyDown" else 0)

    def click(self, x: float, y: float) -> None:
        self.mouse("mouseMoved", x, y)
        self.mouse("mousePressed", x, y, "left", 1)
        self.mouse("mouseReleased", x, y, "left", 1)

    def key(self, key: str, code: str, vk: int, modifiers: int = 0, text: str | None = None) -> None:
        d = dict(type="rawKeyDown" if text is None else "keyDown", key=key, code=code, windowsVirtualKeyCode=vk, nativeVirtualKeyCode=vk, modifiers=modifiers)
        if text is not None:
            d["text"] = text
        self.send("Input.dispatchKeyEvent", **d)
        self.send("Input.dispatchKeyEvent", type="keyUp", key=key, code=code, windowsVirtualKeyCode=vk, nativeVirtualKeyCode=vk, modifiers=modifiers)

    def ctrl(self, key: str, code: str, vk: int) -> None:
        self.send("Input.dispatchKeyEvent", type="rawKeyDown", key="Control", code="ControlLeft", windowsVirtualKeyCode=17, nativeVirtualKeyCode=17, modifiers=2)
        self.key(key, code, vk, modifiers=2)
        self.send("Input.dispatchKeyEvent", type="keyUp", key="Control", code="ControlLeft", windowsVirtualKeyCode=17, nativeVirtualKeyCode=17, modifiers=0)

    def alt_alone(self) -> None:
        self.send("Input.dispatchKeyEvent", type="rawKeyDown", key="Alt", code="AltLeft", windowsVirtualKeyCode=18, nativeVirtualKeyCode=18, modifiers=1)
        self.send("Input.dispatchKeyEvent", type="keyUp", key="Alt", code="AltLeft", windowsVirtualKeyCode=18, nativeVirtualKeyCode=18, modifiers=0)


KEYS = {"z": ("z", "KeyZ", 90), "y": ("y", "KeyY", 89)}


def page_url(port: int, timeout: float = 30) -> str:
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            pages = [t for t in json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json", timeout=5)) if t.get("type") == "page"]
            main = [t for t in pages if "tool" not in t.get("url", "")]
            if main:
                return main[0]["webSocketDebuggerUrl"]
        except OSError:
            pass
        time.sleep(0.3)
    raise SystemExit(f"remote debugging のポート {port} に繋がりません")


def run(z: Zigzagu, c: Cdp) -> None:
    active = lambda: c.js("(()=>{const a=document.activeElement;return a&&a!==document.body?(a.dataset.autoId||a.tagName.toLowerCase()):null})()")  # noqa: E731

    def center(sel: str):
        return c.js(f"(()=>{{const e=document.querySelector({json.dumps(sel)});if(!e)return null;const r=e.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]}})()")

    def cells():
        return z.call({"cmd": "cells"})["cells"]

    width = z.call({"cmd": "cells"})["width"]
    geo = c.js("(()=>{const b=document.querySelector('[data-auto-id=\"map-tab-view\"] canvas.map-base');const r=b.getBoundingClientRect();return {l:r.left,t:r.top,w:r.width}})()")
    size = geo["w"] / width

    def cell(x: int, y: int):
        return geo["l"] + (x + 0.5) * size, geo["t"] + (y + 0.5) * size

    def brush():
        s = z.call({"cmd": "tool.state"})
        return s.get("brushSize"), s.get("brushShape")

    def paint_undo(name: str, at: tuple[int, int], expect_focus: str | None) -> None:
        z.call({"cmd": "selectBlock", "block": BLOCK})
        check(active() == expect_focus, f"{name}: 塗る前のフォーカス（{active()}）")
        before = cells()
        c.click(*cell(*at))
        time.sleep(0.2)
        painted = cells()
        check(painted != before, f"{name}: マップをクリックで塗れる")
        check(active() is None, f"{name}: クリックでフォーカスが外れる（{active()}）")
        c.ctrl(*KEYS["z"])
        time.sleep(0.2)
        check(cells() == before, f"{name}: 本物の Ctrl+Z で戻る")
        c.ctrl(*KEYS["y"])
        time.sleep(0.2)
        check(cells() == painted, f"{name}: 本物の Ctrl+Y でまた塗られる")
        z.call({"cmd": "undo"})

    size_sel = "[data-auto-id='tools.map.brushSize']"
    shape_sel = "[data-auto-id='tools.map.brushShape']"

    print("== プルダウンをクリックで開いて選んでから", flush=True)
    b0 = brush()
    c.click(*center(size_sel))
    time.sleep(0.4)
    c.key("ArrowDown", "ArrowDown", 40)
    c.key("Enter", "Enter", 13, text="\r")
    time.sleep(0.2)
    check(brush()[0] != b0[0], f"プルダウンで大きさが変わる（{b0} → {brush()}）")
    paint_undo("大きさのプルダウン", (10, 10), "tools.map.brushSize")

    c.click(*center(size_sel))
    time.sleep(0.4)
    c.key("Escape", "Escape", 27)
    time.sleep(0.2)
    paint_undo("開いて Esc で閉じたプルダウン", (14, 10), "tools.map.brushSize")

    c.click(*center(shape_sel))
    time.sleep(0.4)
    c.key("ArrowDown", "ArrowDown", 40)
    c.key("Enter", "Enter", 13, text="\r")
    time.sleep(0.2)
    paint_undo("形のプルダウン", (18, 10), "tools.map.brushShape")

    print("== プルダウンの上のキー", flush=True)
    c.js("document.activeElement&&document.activeElement.blur();true")
    c.key("b", "KeyB", 66, text="b")
    tool0 = z.call({"cmd": "tool.state"}).get("tool")
    c.js(f"document.querySelector({json.dumps(size_sel)}).focus();true")
    s0 = brush()[0]
    c.key("ArrowUp", "ArrowUp", 38)
    time.sleep(0.1)
    check(brush()[0] != s0, f"矢印キーはプルダウンの項目を動かす（{s0} → {brush()[0]}）")
    c.key("n", "KeyN", 78, text="n")
    time.sleep(0.1)
    check(z.call({"cmd": "tool.state"}).get("tool") == tool0 == "fill", "プルダウンの上の N は道具を変えない")
    c.js("document.activeElement&&document.activeElement.blur();true")
    c.key("n", "KeyN", 78, text="n")
    for _ in range(6):
        c.key("[", "BracketLeft", 219, text="[")
    c.js(f"(()=>{{const s=document.querySelector({json.dumps(shape_sel)});s.selectedIndex=0;s.dispatchEvent(new Event('change',{{bubbles:true}}));return 1}})()")

    print("== チェックをクリックしたあと", flush=True)
    sp = center("[data-auto-id='tools.smartPath']")
    c.click(*sp)
    c.click(*sp)
    time.sleep(0.1)
    paint_undo("スマートパスのチェック", (22, 10), "tools.smartPath")

    print("== 文字の入力欄の中の Ctrl+Z", flush=True)
    text_id = "tree.filter"  # マップの一覧の絞り込みの欄（どのタブでも見えている文字の入力欄）
    z.call({"cmd": "selectBlock", "block": BLOCK})
    c.click(*cell(6, 16))
    time.sleep(0.2)
    painted = cells()
    c.click(*center(f"[data-auto-id='{text_id}']"))
    time.sleep(0.1)
    check(active() == text_id, f"入力欄をクリックするとフォーカスが入る（{active()}）")
    c.ctrl(*KEYS["z"])
    time.sleep(0.2)
    check(cells() == painted, "入力欄の中の Ctrl+Z はマップを戻さない")
    c.click(*cell(20, 2))
    time.sleep(0.1)
    check(active() is None, "マップをクリックすると入力欄からもフォーカスが外れる")
    z.call({"cmd": "undo"})
    z.call({"cmd": "undo"})

    print("== Alt を単独で押したあと", flush=True)
    z.call({"cmd": "selectBlock", "block": BLOCK})
    before = cells()
    c.alt_alone()
    c.click(*cell(8, 18))
    time.sleep(0.2)
    check(cells() != before, "Alt のあとマップをクリックで塗れる")
    c.ctrl(*KEYS["z"])
    time.sleep(0.2)
    check(cells() == before, "Alt のあとの Ctrl+Z で戻る")
    c.alt_alone()
    c.ctrl(*KEYS["z"])
    c.ctrl(*KEYS["z"])
    time.sleep(0.3)
    check(not z.call({"cmd": "state"})["dialogs"], "Alt のあとに Ctrl+Z を重ねても終了の確認が出ない")
    c.key("Escape", "Escape", 27)

    print("== ボタンを重ねて押したあと", flush=True)
    z.call({"cmd": "selectBlock", "block": BLOCK})
    h0 = z.call({"cmd": "state"})["history"]
    before = cells()
    x, y = cell(2, 17)
    c.mouse("mouseMoved", x, y)
    c.mouse("mousePressed", x, y, "left", 1)
    c.mouse("mousePressed", x, y, "right", 1)
    c.mouse("mouseReleased", x, y, "left", 1)
    c.mouse("mouseReleased", x, y, "right", 1)
    time.sleep(0.2)
    c.key("Escape", "Escape", 27)
    after = cells()
    for cx in (4, 6, 8, 10):
        c.mouse("mouseMoved", *cell(cx, 17))
    time.sleep(0.2)
    check(cells() == after, "全部のボタンを離したあとは、押さずに動かしても描かれない")
    check(z.call({"cmd": "state"})["history"] == h0 + 1, "履歴は 1 件だけ増える")
    c.ctrl(*KEYS["z"])
    time.sleep(0.2)
    check(cells() == before, "Ctrl+Z で戻る")

    menu_active = lambda: c.js("!!document.querySelector('.menu-top.active')")  # noqa: E731

    print("== Alt のあとマップをクリックすると、メニューの状態が解ける（Ctrl+Z を挟まない）", flush=True)
    c.key("n", "KeyN", 78, text="n")
    z.call({"cmd": "selectBlock", "block": BLOCK})
    h0 = z.call({"cmd": "state"})["history"]
    c.alt_alone()
    time.sleep(0.1)
    check(menu_active(), "Alt を単独で押すとメニューがキー操作の状態になる")
    c.click(*cell(12, 14))
    time.sleep(0.2)
    check(not menu_active(), "マップのクリックでメニューのキー操作の状態が解ける")
    c.key("b", "KeyB", 66, text="b")
    time.sleep(0.1)
    check(z.call({"cmd": "tool.state"}).get("tool") == "fill", "そのあとの修飾なしの B は道具の切り替えになる")
    check(not z.call({"cmd": "state"})["dialogs"], "ダイアログが出ていない")
    c.key("n", "KeyN", 78, text="n")
    while z.call({"cmd": "state"})["history"] > h0:
        z.call({"cmd": "undo"})
    # mousedown を伴わない pointerdown だけでも解ける（MenuBar の pointerdown の capture。マップの面は mousedown が出ない）
    c.alt_alone()
    time.sleep(0.1)
    c.js("document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0}));true")
    check(not menu_active(), "メニューの外の pointerdown だけでもキー操作の状態が解ける")
    c.key("Escape", "Escape", 27)

    print("== Alt+ドラッグ（入れ替え）のあとに Alt を離しても、メニューの状態にならない", flush=True)
    h0 = z.call({"cmd": "state"})["history"]
    (ax, ay), (bx, by) = cell(4, 4), cell(7, 4)
    c.modifier("rawKeyDown", "Alt")
    c.mouse("mouseMoved", ax, ay, modifiers=1)
    c.mouse("mousePressed", ax, ay, "left", 1, modifiers=1)
    c.mouse("mouseMoved", bx, by, modifiers=1)
    c.mouse("mouseReleased", bx, by, "left", 1, modifiers=1)
    c.modifier("keyUp", "Alt")
    time.sleep(0.2)
    check(not menu_active(), "Alt+ドラッグのあと、メニューはキー操作の状態にならない")
    c.key("b", "KeyB", 66, text="b")
    time.sleep(0.1)
    check(z.call({"cmd": "tool.state"}).get("tool") == "fill", "そのあとの B は道具の切り替えになる（メニューに取られない）")
    c.key("n", "KeyN", 78, text="n")
    c.key("Escape", "Escape", 27)
    while z.call({"cmd": "state"})["history"] > h0:
        z.call({"cmd": "undo"})

    print("== 浮いたウィンドウ（透明度のスライダー）を本物のクリックで使ったあと", flush=True)
    z.call({"cmd": "action", "id": "view.opacity"})
    time.sleep(0.3)
    slider = center("[data-auto-id='view.opacity.slider']")
    check(slider is not None, "透明度のウィンドウが開く")
    if slider:
        c.click(*slider)
        time.sleep(0.2)
        check(active() == "view.opacity.slider", f"スライダーをクリックするとフォーカスが入る（{active()}）")
        c.key("ArrowLeft", "ArrowLeft", 37)
        time.sleep(0.1)
        paint_undo("透明度のスライダー", (10, 12), "view.opacity.slider")
        z.call({"cmd": "click", "id": "view.opacity.close"})
        time.sleep(0.2)

    print("== 押下の途中の pointercancel・lostpointercapture（矩形塗りは取りやめ）", flush=True)
    c.js("window.__zzPid=null;document.addEventListener('pointerdown',e=>{window.__zzPid=e.pointerId},true);true")
    for name, script in (
        ("pointercancel", "(()=>{const p=window.__zzPid;const el=document.elementFromPoint(%f,%f);"
                          "el.dispatchEvent(new PointerEvent('pointercancel',{pointerId:p,bubbles:true}));return p})()"),
        # CDP の入力では捕まえが付かないことがあるので、外れたときのイベントをこちらで送る
        ("lostpointercapture", "(()=>{const p=window.__zzPid;const el=document.elementFromPoint(%f,%f);"
                               "el.dispatchEvent(new PointerEvent('lostpointercapture',{pointerId:p,bubbles:true}));return p})()"),
    ):
        z.call({"cmd": "selectBlock", "block": BLOCK})
        h0 = z.call({"cmd": "state"})["history"]
        before = cells()
        (sx, sy), (ex, ey) = cell(3, 6), cell(8, 9)
        c.modifier("rawKeyDown", "Control")
        c.mouse("mouseMoved", sx, sy, modifiers=2)
        c.mouse("mousePressed", sx, sy, "left", 1, modifiers=2)
        c.mouse("mouseMoved", ex, ey, modifiers=2)
        time.sleep(0.1)
        got = c.js(script % (ex, ey))
        check(got is not None, f"{name}: ドラッグ中に送れる（{got}）")
        c.mouse("mouseReleased", ex, ey, "left", 1, modifiers=2)
        c.modifier("keyUp", "Control")
        time.sleep(0.2)
        check(cells() == before, f"{name}: 矩形塗りは取りやめになり、マップは変わらない")
        check(z.call({"cmd": "state"})["history"] == h0, f"{name}: 履歴も増えない")
        c.mouse("mouseMoved", *cell(12, 9))
        time.sleep(0.1)
        check(cells() == before, f"{name}: そのあと動かしても描かれない")
        while z.call({"cmd": "state"})["history"] > h0:
            z.call({"cmd": "undo"})


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rom", required=True)
    ap.add_argument("--exe")
    ap.add_argument("--cdp-port", type=int, default=PORTS[1])
    ap.add_argument("--work")
    a = ap.parse_args()
    # 自動操作のポート（zz.free_port）が CDP のポートとぶつからないよう、CDP のポートを範囲から外す
    if PORTS[0] <= a.cdp_port <= PORTS[1]:
        lo, hi = (PORTS[0], a.cdp_port - 1) if a.cdp_port > PORTS[0] else (PORTS[0] + 1, PORTS[1])
        zz.free_port = lambda lo=lo, hi=hi, f=zz.free_port: f(lo, hi)
    probe = socket.socket()
    try:
        probe.bind(("127.0.0.1", a.cdp_port))
    except OSError:
        raise SystemExit(f"CDP のポート {a.cdp_port} は使用中です（--cdp-port で変えてください）")
    finally:
        probe.close()
    with tempfile.TemporaryDirectory(prefix="zzm-real-", ignore_cleanup_errors=True) as tmp:
        work = pathlib.Path(a.work) if a.work else pathlib.Path(tmp)
        work.mkdir(parents=True, exist_ok=True)
        profile = work / "profile"
        shutil.rmtree(profile, ignore_errors=True)
        profile.mkdir()
        os.environ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = f"--remote-debugging-port={a.cdp_port}"
        os.environ["WEBVIEW2_USER_DATA_FOLDER"] = str(work / "wv2")
        with Zigzagu(a.exe, profile=str(profile), extra=["--mute-audio"]) as z:
            z.call({"cmd": "resize", "width": 1280, "height": 900})
            z.call({"cmd": "open", "rom": a.rom})
            z.call({"cmd": "selectMap", "bank": 3, "map": 0})
            z.call({"cmd": "tab", "name": "map"})
            c = Cdp(page_url(a.cdp_port))
            try:
                run(z, c)
            finally:
                c.ws.close()
    print("失敗: " + str(len(failures)))
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
