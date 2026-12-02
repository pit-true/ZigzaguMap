import type { Command, CommandRecord, EditorContext } from "./Command.js";
import { CommandGroup } from "./CommandGroup.js";

/** CommandBus が知らせる出来事の種類。 */
export type CommandEventType = "execute" | "undo" | "redo" | "clear";

/** CommandBus が購読者へ渡す出来事。 */
export interface CommandEvent {
  readonly type: CommandEventType;
  /** 対象のコマンド（clear のときは null）。 */
  readonly command: Command | null;
}

/** execute の追加の指定。 */
export interface ExecuteOptions {
  /** 直前のコマンドにまとめる（まとめられなければ普通に積む）。ドラッグ中の 2 回目以降に使う。 */
  readonly merge?: boolean;
  /**
   * 履歴の先頭がこのコマンドなら、そこへまとめる。まとめられない種類（`paintCells` と `paintBlocks` など）なら、
   * 2 つを 1 つの `group` にして先頭を置き換える。先頭が違う（ほかの操作が積まれた・元に戻した）ときは普通に積む。
   * マウスのボタンを押してから離すまでの描画を、必ず履歴 1 件にするため（#574）。`merge` より先に見る。
   */
  readonly into?: Command;
}

/** 購読者。 */
export type CommandListener = (event: CommandEvent) => void;

/** コマンドを実行し、アンドゥ・リドゥの履歴を持つクラス。 */
export class CommandBus {
  private readonly done: Command[] = [];
  private readonly undone: Command[] = [];
  private readonly listeners = new Set<CommandListener>();

  constructor(private readonly context: EditorContext) {}

  /**
   * コマンドを実行して履歴に積む。リドゥの履歴は消える。
   * `merge` を指定すると、直前のコマンドがまとめられる場合は履歴を増やさずにまとめる。
   * 戻り値は、`command` を入れた履歴の 1 件（積んだなら `command`、まとめたならまとめた先、`into` で group にしたならその group）。
   */
  execute(command: Command, options: ExecuteOptions = {}): Command {
    command.do(this.context);
    const last = this.done[this.done.length - 1];
    let entry: Command = command;
    if (options.into !== undefined && last !== undefined && last === options.into && this.undone.length === 0) {
      if (last.merge?.(command) === true) entry = last;
      else this.done[this.done.length - 1] = entry = new CommandGroup([last, command]);
    } else if (options.into === undefined && options.merge === true && this.undone.length === 0 && last?.merge?.(command) === true) entry = last;
    else this.done.push(command);
    this.undone.length = 0;
    this.emit({ type: "execute", command });
    return entry;
  }

  /** 直前のコマンドを取り消す。取り消すものが無ければ false。 */
  undo(): boolean {
    const command = this.done.pop();
    if (!command) return false;
    command.undo(this.context);
    this.undone.push(command);
    this.emit({ type: "undo", command });
    return true;
  }

  /**
   * 直前に実行したコマンド `command` を取り消し、やり直しの履歴にも残さない（無かったことにする）。
   * 履歴の先頭が `command` でなければ何もせず false。購読者には undo として知らせる（描き直し・未出力の印のため）。
   * ダブルクリックでマップを開くとき、その 1 回目・2 回目のクリックで描いた分を消すのに使う。
   */
  retract(command: Command): boolean {
    if (this.done[this.done.length - 1] !== command) return false;
    this.done.pop();
    command.undo(this.context);
    this.emit({ type: "undo", command });
    return true;
  }

  /** 取り消したコマンドをやり直す。やり直すものが無ければ false。 */
  redo(): boolean {
    const command = this.undone.pop();
    if (!command) return false;
    command.do(this.context);
    this.done.push(command);
    this.emit({ type: "redo", command });
    return true;
  }

  /** 履歴の先頭（直前に実行した・やり直したコマンド。無ければ null）。 */
  get last(): Command | null {
    return this.done[this.done.length - 1] ?? null;
  }

  /** 次にやり直すコマンド（無ければ null。MCP の edit_redo が自分の書き換えか確かめるのに使う。#521）。 */
  get nextRedo(): Command | null {
    return this.undone[this.undone.length - 1] ?? null;
  }

  /** アンドゥできるか。 */
  get canUndo(): boolean {
    return this.done.length > 0;
  }

  /** リドゥできるか。 */
  get canRedo(): boolean {
    return this.undone.length > 0;
  }

  /** 実行済み（取り消していない）コマンドの一覧を、古い順に JSON の形で返す。 */
  history(): CommandRecord[] {
    return this.done.map((c) => ({ name: c.name, args: c.args }));
  }

  /** 取り消した（やり直せる）コマンドの一覧を、次にやり直すものから順に返す（Phase5 #402 の履歴の窓）。 */
  redoHistory(): CommandRecord[] {
    return [...this.undone].reverse().map((c) => ({ name: c.name, args: c.args }));
  }

  /** 実行済みのコマンドの数（履歴の今の位置。0 は最初の状態）。 */
  get position(): number {
    return this.done.length;
  }

  /**
   * 履歴の位置を `position` にする（そこまで元に戻す・やり直す。#402）。範囲の外は端に寄せる。
   * 1 つずつ undo・redo するので、購読者には 1 回ごとに知らせる。動かした回数を返す。
   */
  goTo(position: number): number {
    const target = Math.max(0, Math.min(this.done.length + this.undone.length, Math.floor(position)));
    let steps = 0;
    while (this.done.length > target && this.undo()) steps++;
    while (this.done.length < target && this.redo()) steps++;
    return steps;
  }

  /** 履歴を空にする（ROM を開き直したときなど）。 */
  clear(): void {
    this.done.length = 0;
    this.undone.length = 0;
    this.emit({ type: "clear", command: null });
  }

  /** 出来事を購読する。戻り値の関数で購読をやめる。 */
  subscribe(listener: CommandListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: CommandEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}
