import { describe, expect, it, vi } from "vitest";
import { BlockGrid, CommandBus, PaintBlocksCommand, PaintCellValuesCommand, type Command, type MapId } from "@zigzagumap/core";
import type { EditorState } from "../src/app/EditorState";
import { BlockWriter } from "../src/input/BlockWriter";
import { MapCells } from "../src/input/MapCells";
import { MapExtras } from "../src/app/mapExtras";
import type { PreviewCanvas } from "../src/input/PreviewCanvas";

const MAIN = { bank: 3, map: 0 };
const OTHER = { bank: 3, map: 1 };
const key = (id: MapId) => `${id.bank}.${id.map}`;

/** MapCells が使うところだけの EditorState（主マップ 3.0 は読み込み済み。3.1 は `load` を呼ぶと `gate` を待って読み込む）。 */
function setup(options: { failLoad?: boolean } = {}) {
  const grids: Record<string, BlockGrid> = { "3.0": new BlockGrid(8, 8), "3.1": new BlockGrid(8, 8) };
  const bus = new CommandBus({ grid: (id) => grids[key(id)]! });
  const loaded = new Set(["3.0"]);
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const setStatus = vi.fn();
  const state = {
    session: {
      bus,
      project: {
        loaded: (id: MapId) => (loaded.has(key(id)) ? { grid: grids[key(id)] } : null),
        load: async (id: MapId) => {
          await gate;
          if (options.failLoad) throw new Error("読めない");
          loaded.add(key(id));
        },
      },
    },
    map: { id: MAIN, doc: { width: 8, height: 8 }, tiles: { triple: { isTripleChild: () => false } } },
    settings: { data: { pasteMovements: false } },
    setStatus,
  } as unknown as EditorState;
  const cells = new MapCells(state);
  const writer = new BlockWriter(state, cells, {} as PreviewCanvas, () => false);
  return { cells, writer, bus, grid: grids["3.0"]!, other: grids["3.1"]!, open, setStatus };
}

const blocks = (id: MapId, x: number, y: number, block: number): Command => new PaintBlocksCommand({ ...id, cells: [{ x, y, block }] });
const values = (id: MapId, x: number, y: number, block: number, movement: number): Command => new PaintCellValuesCommand({ ...id, cells: [{ x, y, block, movement }] });
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("1 回の押下は履歴 1 件（#574）", () => {
  it("押している間の書き込みは、種類が違っても 1 件にまとまり、1 回の undo で全部戻る", () => {
    const { cells, bus, grid } = setup();
    cells.run([MAIN], () => [blocks(MAIN, 7, 7, 1)], false, false);
    cells.pressStart();
    cells.run([MAIN], () => [values(MAIN, 0, 0, 2, 4)], true, false);
    cells.run([MAIN], () => [blocks(MAIN, 1, 0, 3)], true, true);
    cells.run([MAIN], () => [values(MAIN, 2, 0, 4, 4)], true, true);
    cells.pressEnd();
    expect(bus.position).toBe(2);
    bus.undo();
    expect([grid.getCell(0, 0), grid.getCell(1, 0), grid.getCell(2, 0)]).toEqual([0, 0, 0]);
    expect(grid.getBlock(7, 7)).toBe(1);
  });

  it("押したときに何も書かず、続きだけ書いても、前の操作にはまとめない", () => {
    const { cells, bus, grid } = setup();
    cells.pressStart();
    cells.run([MAIN], () => [blocks(MAIN, 7, 7, 1)], true, false);
    cells.pressEnd();
    cells.pressStart();
    cells.run([MAIN], () => [], true, false);
    cells.run([MAIN], () => [blocks(MAIN, 0, 0, 2)], true, true);
    cells.run([MAIN], () => [blocks(MAIN, 1, 0, 2)], true, true);
    cells.pressEnd();
    expect(bus.position).toBe(2);
    bus.undo();
    expect([grid.getBlock(0, 0), grid.getBlock(1, 0), grid.getBlock(7, 7)]).toEqual([0, 0, 1]);
  });

  it("押下の途中にほかの操作が積まれたら、それにはまとめない", () => {
    const { cells, bus } = setup();
    cells.pressStart();
    cells.run([MAIN], () => [blocks(MAIN, 0, 0, 1)], true, false);
    const other = blocks(MAIN, 5, 5, 9);
    bus.execute(other);
    cells.run([MAIN], () => [blocks(MAIN, 1, 0, 1)], true, true);
    cells.pressEnd();
    expect(bus.position).toBe(3);
    expect(bus.history()[1]!.args).toEqual(other.args);
  });

  it("押下の外の書き込みは今までどおり merge に従う", () => {
    const { cells, bus } = setup();
    cells.run([MAIN], () => [blocks(MAIN, 0, 0, 1)], true, false);
    cells.run([MAIN], () => [blocks(MAIN, 1, 0, 1)], true, true);
    expect(bus.position).toBe(1);
    cells.run([MAIN], () => [values(MAIN, 2, 0, 1, 1)], true, true);
    expect(bus.position).toBe(2);
  });

  it("隣のマップの読み込みを待って離したあとに実行されても、その押下の 1 件に入る。次の押下は別の 1 件", async () => {
    const { cells, bus, grid, other, open } = setup();
    cells.pressStart();
    cells.run([OTHER], () => [blocks(OTHER, 0, 0, 1)], true, false);
    cells.run([MAIN], () => [blocks(MAIN, 0, 0, 1)], true, true);
    cells.pressEnd();
    cells.pressStart();
    cells.run([MAIN], () => [blocks(MAIN, 1, 0, 2)], true, false);
    cells.pressEnd();
    expect(bus.position).toBe(0);
    expect(cells.pending).toBe(true);
    open();
    await cells.settle();
    expect(bus.position).toBe(2);
    bus.undo();
    expect([grid.getBlock(0, 0), grid.getBlock(1, 0), other.getBlock(0, 0)]).toEqual([1, 0, 1]);
    bus.undo();
    expect([grid.getBlock(0, 0), other.getBlock(0, 0)]).toEqual([0, 0]);
  });

  it("押下の記録が残ったまま（離したのが届かない）押下の外から merge=false で書いても、前の描画にはまとめない", () => {
    const { cells, bus } = setup();
    cells.pressStart();
    cells.run([MAIN], () => [blocks(MAIN, 0, 0, 1)], true, false);
    cells.run([MAIN], () => [blocks(MAIN, 1, 0, 1)], true, true);
    // pressEnd が来ないまま、マップ作成補助や貼り付けが書く
    cells.run([MAIN], () => [blocks(MAIN, 2, 0, 1)], true, false);
    expect(bus.position).toBe(2);
    bus.undo();
    expect(bus.position).toBe(1);
  });

  it("ダブルクリックで開くときは、その押下で描いた 1 件を取り消す", async () => {
    const { cells, bus, grid } = setup();
    cells.run([MAIN], () => [blocks(MAIN, 7, 7, 1)], false, false);
    cells.pressStart();
    cells.run([MAIN], () => [blocks(MAIN, 0, 0, 2)], true, false);
    cells.run([MAIN], () => [values(MAIN, 1, 0, 2, 3)], true, true);
    cells.pressEnd();
    expect(await cells.retractPresses()).toBe(1);
    expect(bus.position).toBe(1);
    expect(bus.canRedo).toBe(false);
    expect([grid.getCell(0, 0), grid.getCell(1, 0), grid.getBlock(7, 7)]).toEqual([0, 0, 1]);
  });
});

describe("読み込みを待っている描画と元に戻す（#574）", () => {
  it("待っているものが無ければ pending は false", () => {
    const { cells } = setup();
    expect(cells.pending).toBe(false);
  });

  /** マップタブと移動エリアタブの MapCells だけを持つ MapExtras（afterPainting だけを使う）。 */
  const extrasOf = (map: MapCells, movement: MapCells): MapExtras =>
    Object.assign(Object.create(MapExtras.prototype) as MapExtras, { tabs: { map: { painter: { cells: map } }, movement: { painter: { cells: movement } } } });

  it("afterPainting: 待つものが無ければ、その場で実行して値を返す（Promise にしない）", () => {
    const a = setup();
    const b = setup();
    a.cells.run([MAIN], () => [blocks(MAIN, 0, 0, 1)], false, false);
    const r = extrasOf(a.cells, b.cells).afterPainting(() => a.bus.undo());
    expect(r).toBe(true);
    expect(a.bus.position).toBe(0);
  });

  it("afterPainting: マップタブと移動エリアタブの両方が待っていれば、両方が済んでから実行する", async () => {
    const a = setup();
    const b = setup();
    a.cells.run([OTHER], () => [blocks(OTHER, 0, 0, 1)], true, false);
    b.cells.run([OTHER], () => [blocks(OTHER, 1, 0, 1)], true, false);
    const seen: number[] = [];
    const r = extrasOf(a.cells, b.cells).afterPainting(() => seen.push(a.bus.position, b.bus.position));
    expect(r).toBeInstanceOf(Promise);
    expect(seen).toEqual([]);
    b.open();
    a.open();
    await r;
    expect(seen).toEqual([1, 1]);
  });

  it("afterPainting: 移動エリアタブだけが待っていれば、そちらのあとで実行する", async () => {
    const a = setup();
    const b = setup();
    b.cells.run([OTHER], () => [blocks(OTHER, 1, 0, 1)], true, false);
    const r = extrasOf(a.cells, b.cells).afterPainting(() => b.bus.position);
    expect(r).toBeInstanceOf(Promise);
    b.open();
    expect(await r).toBe(1);
  });

  it("enqueue した元に戻すは、待っている描画のあとで、そのあとに描いたものより先に実行する", async () => {
    const { cells, bus, grid, open } = setup();
    cells.run([MAIN], () => [blocks(MAIN, 7, 7, 1)], false, false);
    cells.pressStart();
    cells.run([OTHER], () => [blocks(OTHER, 0, 0, 1)], true, false);
    cells.pressEnd();
    const order: string[] = [];
    const first = cells.enqueue(() => order.push(`undo1:${bus.position}`) && bus.undo());
    const second = cells.enqueue(() => order.push(`undo2:${bus.position}`) && bus.undo());
    // 待っている間に描いたものは、元に戻すのあと
    cells.pressStart();
    cells.run([MAIN], () => [blocks(MAIN, 3, 3, 5)], true, false);
    cells.pressEnd();
    open();
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    await cells.settle();
    expect(order).toEqual(["undo1:2", "undo2:1"]);
    expect(bus.position).toBe(1);
    expect([grid.getBlock(7, 7), grid.getBlock(3, 3)]).toEqual([0, 5]);
  });

  it("読み込みに失敗したら書かずにステータスバーに出す", async () => {
    const { cells, bus, open, setStatus } = setup({ failLoad: true });
    cells.pressStart();
    cells.run([OTHER], () => [blocks(OTHER, 0, 0, 1)], true, false);
    cells.pressEnd();
    open();
    await cells.settle();
    await flush();
    expect(bus.position).toBe(0);
    expect(setStatus).toHaveBeenCalledWith(expect.stringContaining("読み込めなかった"), undefined, true);
  });
});

describe("袋で移動許可を自動で選ぶとき（#574）", () => {
  it("移動許可の決まらないブロックのマスには今の移動許可を入れ、ドラッグ全体が paintCells 1 件になる", () => {
    const { cells, writer, bus, grid } = setup();
    grid.setCell(1, 0, (0x0c << 10) | 9);
    grid.setCell(2, 0, (0x01 << 10) | 9);
    cells.pressStart();
    // 1 回目は全部が使われていないブロック、2 回目は混ざる。今までは、混ざった 1 回の書き込みは移動許可を書かない paintBlocks になり、
    // 決まるブロックのマス (2,0) の移動許可は 0x01 のままだった。今は決まるマスに 0x0c を書き、決まらないマスは今の値を入れて paintCells にする。
    // （今までも、全部が決まる書き込み（paintCells）と、決まらないマスを含む書き込み（paintBlocks）が同じ押下に来ると 2 件に分かれた）
    writer.write([{ x: 0, y: 0, block: 0x0a }], true, false, true, true);
    writer.write([{ x: 1, y: 0, block: 0x0a }, { x: 2, y: 0, block: 0x01, movement: 0x0c }], true, true, true, true);
    cells.pressEnd();
    expect(bus.history().map((r) => r.name)).toEqual(["paintCells"]);
    expect([grid.getCell(0, 0), grid.getCell(1, 0), grid.getCell(2, 0)]).toEqual([0x0a, (0x0c << 10) | 0x0a, (0x0c << 10) | 0x01]);
    bus.undo();
    expect([grid.getCell(0, 0), grid.getCell(1, 0), grid.getCell(2, 0)]).toEqual([0, (0x0c << 10) | 9, (0x01 << 10) | 9]);
  });

  it("自動で選ばないとき（keepMovements なし）は今までどおり paintBlocks", () => {
    const { cells, writer, bus } = setup();
    cells.pressStart();
    writer.write([{ x: 0, y: 0, block: 0x0a }], true, false, true);
    writer.write([{ x: 1, y: 0, block: 0x0b }], true, true, true);
    cells.pressEnd();
    expect(bus.history().map((r) => r.name)).toEqual(["paintBlocks"]);
  });
});
