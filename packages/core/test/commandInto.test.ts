import { describe, expect, it } from "vitest";
import { BlockGrid, CommandBus, CommandGroup, PaintBlocksCommand, PaintCellValuesCommand, type EditorContext, type MapId } from "../src/index.js";

/** マップごとの配置を持つ文脈（`bank.map` で引く）。 */
function context(grids: Record<string, BlockGrid>): EditorContext {
  return { grid: (id: MapId) => grids[`${id.bank}.${id.map}`]! };
}

const blocks = (map: number, cells: [number, number, number][]) => new PaintBlocksCommand({ bank: 3, map, cells: cells.map(([x, y, block]) => ({ x, y, block })) });
const values = (map: number, cells: [number, number, number, number][]) =>
  new PaintCellValuesCommand({ bank: 3, map, cells: cells.map(([x, y, block, movement]) => ({ x, y, block, movement })) });

describe("CommandBus の into（1 回の押下を履歴 1 件にする。#574）", () => {
  it("同じ種類はまとめ、違う種類は group にして先頭を置き換える。1 回の undo で全部戻る", () => {
    const grid = new BlockGrid(4, 1, Uint16Array.from([(1 << 10) | 1, (1 << 10) | 1, (1 << 10) | 1, (1 << 10) | 1]));
    const bus = new CommandBus(context({ "3.0": grid }));
    bus.execute(blocks(0, [[3, 0, 7]]));
    const first = values(0, [[0, 0, 5, 4]]);
    expect(bus.execute(first)).toBe(first);
    expect(bus.execute(values(0, [[1, 0, 6, 4]]), { into: first })).toBe(first);
    const group = bus.execute(blocks(0, [[2, 0, 9]]), { into: first });
    expect(group).toBeInstanceOf(CommandGroup);
    expect(bus.last).toBe(group);
    expect(bus.position).toBe(2);
    // 続きは group へまとめる
    expect(bus.execute(values(0, [[0, 0, 8, 2]]), { into: group })).toBe(group);
    expect(bus.position).toBe(2);
    expect(bus.undo()).toBe(true);
    expect([...Array(4)].map((_, x) => grid.getCell(x, 0))).toEqual([(1 << 10) | 1, (1 << 10) | 1, (1 << 10) | 1, (1 << 10) | 7]);
    expect(bus.redo()).toBe(true);
    expect([...Array(4)].map((_, x) => grid.getCell(x, 0))).toEqual([(2 << 10) | 8, (4 << 10) | 6, (1 << 10) | 9, (1 << 10) | 7]);
  });

  it("先頭が into でなければ（ほかの操作が積まれた・元に戻した）普通に積む", () => {
    const grid = new BlockGrid(3, 1);
    const bus = new CommandBus(context({ "3.0": grid }));
    const first = blocks(0, [[0, 0, 1]]);
    bus.execute(first);
    bus.execute(blocks(0, [[1, 0, 2]]));
    const third = blocks(0, [[2, 0, 3]]);
    expect(bus.execute(third, { into: first })).toBe(third);
    expect(bus.position).toBe(3);
    bus.undo();
    const fourth = blocks(0, [[2, 0, 4]]);
    expect(bus.execute(fourth, { into: third })).toBe(fourth);
    expect(bus.position).toBe(3);
  });

  it("into を渡すと merge は見ない（前の操作にはまとめない）", () => {
    const grid = new BlockGrid(2, 1);
    const bus = new CommandBus(context({ "3.0": grid }));
    const first = blocks(0, [[0, 0, 1]]);
    bus.execute(first);
    const other = blocks(0, [[0, 0, 2]]);
    bus.execute(other, { merge: true, into: blocks(0, []) });
    expect(bus.position).toBe(2);
  });
});

describe("CommandGroup.merge の順（#574）", () => {
  it("同じマップの後ろのコマンドを越えてまとめない（重なったマスも 1 回の undo で元に戻る）", () => {
    const grid = new BlockGrid(2, 1, Uint16Array.from([(1 << 10) | 1, (1 << 10) | 1]));
    const bus = new CommandBus(context({ "3.0": grid }));
    const a = values(0, [[1, 0, 2, 3]]);
    bus.execute(a);
    const g = bus.execute(blocks(0, [[0, 0, 4]]), { into: a });
    // a と同じ種類だが、間に同じマップの paintBlocks があるので、後ろに足す
    bus.execute(values(0, [[0, 0, 5, 6]]), { into: g });
    expect((g.args["commands"] as unknown[]).length).toBe(3);
    bus.undo();
    expect([grid.getCell(0, 0), grid.getCell(1, 0)]).toEqual([(1 << 10) | 1, (1 << 10) | 1]);
  });

  it("違うマップのコマンドは越えて、同じマップのものへまとめる（境界をまたぐドラッグ。#234）", () => {
    const grids = { "3.0": new BlockGrid(2, 1), "3.1": new BlockGrid(2, 1) };
    const bus = new CommandBus(context(grids));
    const g = new CommandGroup([blocks(0, [[0, 0, 1]]), blocks(1, [[0, 0, 2]])]);
    bus.execute(g);
    bus.execute(new CommandGroup([blocks(0, [[1, 0, 3]])]), { into: g });
    expect((g.args["commands"] as unknown[]).length).toBe(2);
    bus.undo();
    expect([grids["3.0"].getCell(0, 0), grids["3.0"].getCell(1, 0), grids["3.1"].getCell(0, 0)]).toEqual([0, 0, 0]);
  });

  it("同じマスへ種類を交互に書いても、1 回の undo で元の値に戻る（group の中身は書いた順に伸びる）", () => {
    const start = Uint16Array.from([(1 << 10) | 1, (2 << 10) | 2]);
    const grid = new BlockGrid(2, 1, start.slice());
    const bus = new CommandBus(context({ "3.0": grid }));
    let into = bus.execute(blocks(0, [[0, 0, 5]]));
    into = bus.execute(values(0, [[0, 0, 6, 3]]), { into });
    into = bus.execute(blocks(0, [[0, 0, 7], [1, 0, 7]]), { into });
    into = bus.execute(values(0, [[1, 0, 8, 4]]), { into });
    expect(bus.position).toBe(1);
    expect(into).toBeInstanceOf(CommandGroup);
    expect((into.args["commands"] as { name: string }[]).map((c) => c.name)).toEqual(["paintBlocks", "paintCells", "paintBlocks", "paintCells"]);
    expect([grid.getCell(0, 0), grid.getCell(1, 0)]).toEqual([(3 << 10) | 7, (4 << 10) | 8]);
    bus.undo();
    expect([grid.getCell(0, 0), grid.getCell(1, 0)]).toEqual([...start]);
    bus.redo();
    expect([grid.getCell(0, 0), grid.getCell(1, 0)]).toEqual([(3 << 10) | 7, (4 << 10) | 8]);
  });
});
