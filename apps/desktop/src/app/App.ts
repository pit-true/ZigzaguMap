import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isWorkMapId, type CommandBus, type MapId } from "@zigzagumap/core";
import { ja } from "../i18n/ja";
import { messageBox } from "../ui/MessageBox";
import { MapImage } from "../ui/map/MapImage";
import type { MapView } from "../ui/map/MapView";
import { MapCombo } from "../ui/MapCombo";
import { MapTree } from "../ui/MapTree";
import { MapTreeFilter } from "../ui/MapTreeFilter";
import { installHistoryMouse } from "./historyMouse";
import { MenuBar } from "../ui/MenuBar";
import { Splitter } from "../ui/Splitter";
import { StatusBar } from "../ui/StatusBar";
import { showMapTreeMenu } from "./MapTreeMenu";
import { ProjectWatcher } from "./ProjectWatcher";
import { EventLimitNotice } from "../ui/event/EventLimits";
import { TabControl } from "../ui/TabControl";
import type { ConnectionHost } from "../windows/connection/ConnectionHost";
import type { OpacityPopup } from "../ui/view/OpacityPopup";
import { HeaderTab } from "../ui/header/HeaderTab";
import { GrosserBlockWindow } from "../ui/GrosserBlockWindow";
import { EventTab } from "../ui/event/EventTab";
import { OutsideEventsBar } from "../ui/event/OutsideEventsBar";
import { MapTab } from "../ui/tabs/MapTab";
import { MovementTab } from "../ui/tabs/MovementTab";
import { WildTab } from "../ui/wild/WildTab";
import { installMakeButtons } from "../ui/newmap/MakeButtons";
import { NewMapController } from "../ui/newmap/NewMapController";
import { Toolbar } from "../ui/Toolbar";
import { WorldMapToolbarIcon } from "../ui/WorldMapToolbarIcon";
import { Actions, type ActionTarget } from "./Actions";
import { EditorState } from "./EditorState";
import { FileDialogs } from "./FileDialogs";
import { ImageExport, type ImageKind } from "./ImageExport";
import { SettingPrompts } from "./SettingPrompts";
import { SystemSettings } from "./SystemSettings";
import { buildMapTree, comboGroups, copyNameOf } from "./MapTreeModel";
import { MapNavigation } from "./MapNavigation";
import { buildMenu, recentMenuItems, toolbarLabel, type MenuItem } from "./menuDefinition";
import { ProjectSession } from "./ProjectSession";
import { SessionOpener } from "./SessionOpener";
import { Settings, type SettingsData } from "./Settings";
import { installShortcuts } from "./Shortcuts";
import { timings } from "./timings";
import { UsageService } from "./UsageService";
import { TrainerService } from "./TrainerService";
import { EventActions } from "./EventActions";
import { ChangeTracker } from "./ChangeTracker";
import { scheduleIdleGc } from "../util/idleGc";
import { keepWindowPlacement } from "./WindowPlacementKeeper";
import { openWorldMapWindow } from "../windows/world-map/openWorldMapWindow";
import { WorldMapHost } from "../windows/world-map/WorldMapHost";
import type { ScriptHost } from "../ui/script/ScriptHost";
import { ScriptLink } from "../ui/script/ScriptLink";
import { PlaybackEntry } from "./PlaybackEntry";
import { errorText } from "../util/errors";
import { startMainTheme, toTheme } from "../util/theme";
import { startMainKeymap } from "./keymapSync";
import { jaShortcutEdit } from "../i18n/ja.shortcutEdit";
import type { MixingBag } from "./MixingBag";
import { MapExtras } from "./mapExtras";
import { registerEventKindActions } from "../ui/event/eventVisibility";
import { ViewFeatures } from "./viewFeatures";
import { PenExtras } from "./penExtras";
import { ToolExtras } from "./toolExtras";
import { ViewAids } from "./viewAids";
import { PreviewPlayer } from "./PreviewPlayer";
import { GameClock } from "./GameClock";
import { NpcMotion } from "./NpcMotion";
import { FollowerEntry } from "./FollowerEntry";
import { TimeOfDayView } from "./timeOfDay/TimeOfDayView";
import { MapAnimations } from "./animation/MapAnimations";
import { WeatherEntry } from "./weather/WeatherEntry";
import { takeStartupPrefetch, type StartupArgs } from "./startupPrefetch";
import { McpBridgeControl } from "./mcp/McpBridgeControl";
import { ScriptEditorEntry } from "./ScriptEditorEntry";

/** アプリ全体。画面部品を組み立て、ROM・マップの読み込み、出力、終了を受け持つ。 */
export class App implements ActionTarget {
  readonly state: EditorState;
  readonly actions: Actions;
  /** 番号・名前でマップを開く、戻る・進む。 */
  readonly nav: MapNavigation;
  /** ファイル・フォルダを選ぶダイアログ（自動操作では先に答えを積める）。 */
  readonly files = new FileDialogs();
  /** ROM・プロジェクトフォルダを開く。 */
  readonly opener = new SessionOpener(this);
  readonly system: SystemSettings;
  /** 数を入力して変える設定。 */
  readonly prompts: SettingPrompts;
  private readonly menu: MenuBar;
  private readonly toolbar: Toolbar;
  /** ツールバーのワールドマップエディタのアイコン（ROM のタウンマップから切り出す。#541）。 */
  readonly worldMapIcon: WorldMapToolbarIcon;
  /** 左のマップ一覧（自動操作の `tree.list` も読む）。 */
  readonly tree: MapTree;
  /** マップ一覧の絞り込みの欄（#237）。 */
  readonly treeFilter: MapTreeFilter;
  private readonly combo: MapCombo;
  private readonly splitter: Splitter;
  private readonly statusBar = new StatusBar();
  private readonly left: HTMLElement;
  private readonly hint: HTMLElement;
  readonly grosserBlock: GrosserBlockWindow;
  private readonly eventTab: EventTab;
  /** マップの外のイベントの帯。 */
  readonly outsideBar: OutsideEventsBar;
  readonly tabs: Record<"map" | "movement" | "event", { view: MapView }>;
  private unsubscribeBus: (() => void) | null = null;
  /** 操作のあとの描き直しと未出力の印。 */
  readonly changes = new ChangeTracker(this);
  private closing = false;
  /** ワールドマップエディター（別ウィンドウ）の受け手。 */
  private readonly worldMap = new WorldMapHost({
    session: () => this.state.session,
    currentMap: () => (this.state.map ? { id: this.state.map.id, section: this.state.map.doc.header.regionMapSectionId } : null),
    openMap: (id) => this.openMap(id),
    exportMaps: () => this.exportMaps(false),
    afterPainting: (step) => this.extras.afterPainting(step),
  });
  /** コネクションマネージャーの別ウィンドウの受け手（#561。初めて開くときに読み込む）。 */
  private connectionsValue: Promise<ConnectionHost> | null = null;
  /** スクリプトエディタの入口（窓口は初めてスクリプトを開くときに読み込む）。 */
  private readonly scriptEditor: ScriptEditorEntry;
  /** スクリプト連携（ひな形・取り込み・マップスクリプトの表の書き出し）。 */
  readonly scripts: ScriptLink;
  /** 使われているフラグ・変数などの番号の索引（#227）。 */
  readonly usage: UsageService;
  /** トレーナーの表と trainers.json（#244・#245）。 */
  readonly trainers: TrainerService;
  /** イベントタブの操作（ひな形を置く・イベントの削除など）。 */
  readonly events: EventActions;
  /** 移動エリアの透明度のスライダー（初めて開くときに読み込む）。 */
  opacityPopup: OpacityPopup | null = null;
  /** 新規マップ・作成したマップの保存と読み込み・マップの追加/挿入・マップバンクヘッダー。 */
  readonly newMaps: NewMapController;
  /** 開こうとして読み込めなかったマップ（`B.M`。一覧の印。Phase5 #401。ROM を開き直すと空にする）。 */
  readonly loadFailures = new Set<string>();
  /** ファイルの変化の監視（Phase5 #404。メインのウィンドウに戻ったときに調べる）。 */
  readonly watcher: ProjectWatcher;
  /** 自動操作で起動したか（PC 全体に影響する操作をしない、ウィンドウの位置を覚えない）。 */
  automation = false;
  /** 個人設定の置き場所（通常の場所なら null）。 */
  profileDir: string | null = null;
  /** Phase3 でマップの表示に足したもの（隣の帯・つまみ・使用の印・画像のコピーなど）。 */
  readonly extras: MapExtras;
  /** Phase4 の描く道具の追加分（3 層の印・オートペン・マップ作成補助）。 */
  readonly pen: PenExtras;
  /** Phase5 の描く道具と表示の追加分（道具の帯など）。 */
  readonly tools: ToolExtras;
  /** Phase5 の表示の補助（カーソルの枠・視界の枠・グリッドの設定・移動許可の数値の欄。#391）。 */
  readonly aids: ViewAids;
  readonly previewPlayer: PreviewPlayer;
  /** ループする時計（#471。人物の移動タイプ・タイルアニメが共用する）。 */
  readonly gameClock = new GameClock();
  /** 表示 > 人物を動かす（#471）。 */
  readonly npcMotion: NpcMotion;
  /** 仮の主人公の連れ歩き（#476・#477）。 */
  readonly follower: FollowerEntry;
  readonly playback: PlaybackEntry;
  /** タイルアニメとドア（#473・#474）。既定はオフ。 */
  readonly mapAnimations: MapAnimations;
  /** 天候のプレビュー（#498）。既定はオフ。 */
  readonly weather: WeatherEntry;
  /** ショートカットキーの表と別ウィンドウへの知らせ（Phase5 #392）。 */
  readonly keymap: { sync(): void };
  /** ミキシングバッグ（#236。マップタブ）。 */
  readonly mixingBag: MixingBag;
  /** Phase4 の表示・一覧・調査（接続の境目の注意など）。 */
  readonly views: ViewFeatures;
  /** 時間帯ビューア（Phase6 #434。表示 > 時間帯とツール欄のコンボ）。 */
  readonly timeOfDay: TimeOfDayView;
  /** 設定 > MCP の窓口（Phase7 #521）。窓口の中身はオンにしたときに読み込む。 */
  readonly mcp: McpBridgeControl;
  /** 画面のテーマ（個人設定 `theme`）。変われば道具のウィンドウへも送る。 */
  private readonly theme: { sync(): void };

  constructor(
    private readonly root: HTMLElement,
    settings: Settings,
  ) {
    const state = new EditorState(settings, ja.statusOpenRom);
    this.state = state;
    this.nav = new MapNavigation({ state, openMap: (id) => this.openMap(id), showFromHistory: (id) => this.showMap(id, "history") });
    this.theme = startMainTheme(() => toTheme(state.settings.data.theme));
    // ショートカットキー（#392）。個人設定 `shortcuts` を表に当て、別ウィンドウへも送る
    this.keymap = startMainKeymap(() => state.settings.data.shortcuts);
    state.on("view", () => this.theme.sync());
    this.scripts = new ScriptLink(this);
    state.on("session", () => this.scripts.attach(state.session));
    state.on("session", () => this.loadFailures.clear());
    this.usage = new UsageService(this);
    this.watcher = new ProjectWatcher({
      state,
      reopen: (rom, project) => this.opener.openSession(rom, project, { reload: true, confirmed: true }),
      openMap: (id) => this.openMap(id),
    });
    this.trainers = new TrainerService(this);
    this.events = new EventActions(this);
    this.system = new SystemSettings(state, () => this.automation);
    this.prompts = new SettingPrompts(state, (patch) => this.changeSetting(patch));
    this.actions = new Actions(state, this);
    this.scriptEditor = new ScriptEditorEntry(this);
    this.mcp = new McpBridgeControl(this);
    // 表示 > イベントの種類（#304）
    registerEventKindActions(this.actions, state, (patch) => this.changeSetting(patch));
    this.newMaps = new NewMapController({
      state,
      files: this.files,
      openMap: (id) => this.openMap(id),
      refreshMapList: () => this.refreshMapList(),
      notNeeded: () => this.system.notNeeded(),
    });
    this.newMaps.registerActions(this.actions);
    // ツール > スクリプトファイルの対応表（maps\scripts.json）。画面のコードは初めて開くときに読み込む。
    this.actions.register("tools.scriptsTable", async () => (await import("../ui/script/ScriptsTableDialog")).ScriptsTableDialog.get(this).open());
    this.menu = new MenuBar({
      items: () => this.menuItems(),
      isEnabled: (item) => this.actions.isEnabled(item),
      isChecked: (id) => this.actions.isChecked(id),
      run: (id, label) => this.actions.run(id, label),
    });
    this.toolbar = new Toolbar({
      isEnabled: (when) => this.actions.isEnabledWhen(when),
      isChecked: (id) => this.actions.isChecked(id),
      run: (id) => this.actions.run(id, toolbarLabel(id)),
      setSort: (mode) => this.setSort(mode),
      sortMode: () => state.settings.data.sortMode,
    });
    this.worldMapIcon = new WorldMapToolbarIcon(state, this.toolbar);
    this.tree = new MapTree({
      openMap: (id) => void this.openMap(id),
      isDirty: (id) => state.isDirty(id),
      openMapFile: (path, name) => void this.newMaps.openEntry(path, name),
      // マップ一覧のサムネイル（#315）
      showThumbnails: () => state.settings.data.treeThumbnails,
      thumbnail: (id) => this.views.thumbnails.get(id),
      // 開いている枝に見えているマップの分だけ作る（枝を閉じたら捨てる）
      thumbnailsWanted: (ids) => this.views?.thumbnails.setWanted(ids),
      // 状態の印と右クリック（Phase5 #401）
      loadFailed: (id) => this.loadFailures.has(`${id.bank}.${id.map}`),
      contextMenu: (id, _label, x, y) =>
        showMapTreeMenu(
          {
            openMap: (m) => this.openMap(m),
            copyText: (text) => this.views.copyText(text),
            duplicate: (m) => this.newMaps.duplicate(m),
            setStatus: (text) => this.state.setStatus(text),
          },
          id,
          copyNameOf(this.state.session?.catalog.get(id)),
          x,
          y,
        ),
    });
    this.combo = new MapCombo({ openMap: (id) => void this.openMap(id) });

    this.grosserBlock = new GrosserBlockWindow(state);
    const mapTab = new MapTab(state);
    installMakeButtons(mapTab.element, { makeMap: () => this.newMaps.newMap(), makeBank: () => this.newMaps.makeBank() });
    const movementTab = new MovementTab(state);
    const events = this.events;
    const eventTab = new EventTab(state, {
      openMap: (id) => this.openMap(id),
      scriptFiles: this.scripts.files,
      playScript: (kind, index) => { if (state.map) void this.playback.start({ target: { map: state.map.id, kind, index } }).catch(error => state.setStatus(errorText(error), undefined, true)); },
      deleteEvent: (kind, index) => void events.deleteEvent(kind, index),
      deleteEvents: (list) => void events.deleteEvents(list),
      pickUnused: (kind) => events.pickUnused(kind),
      createWarpMap: (index) => void events.warpMapCreator().then((c) => c.run(index)),
      editTrainer: (index) => void this.trainers.editForPerson(index),
      placeTemplate: (x, y) => void events.placeTemplate(x, y),
      canPlaceTemplate: () => this.state.session?.projectDir != null,
      placePlayer: (x, y) => this.playback.placePlayer(x, y),
      notGlobal: async (labels) => {
        const session = this.state.session;
        if (!session?.projectDir) return [];
        const { ScriptLocator } = await import("../ui/script/ScriptLocator");
        const index = await new ScriptLocator(this, session.files).scriptIndex();
        return labels.filter((label) => { const found = index.findLabel(label); return found !== undefined && !found.global; });
      },
      drawPath: (index) => void this.playback.drawPathFrom(index).catch(error => state.setStatus(errorText(error), undefined, true)),
      placeItemBall: (x, y) => void events.placeItemBall(x, y),
      summaries: () => events.eventSummaries(),
    });
    this.eventTab = eventTab;
    this.tabs = { map: mapTab, movement: movementTab, event: eventTab };
    this.extras = new MapExtras(state, this.actions, { map: mapTab, movement: movementTab, event: eventTab }, (id) => this.openMap(id));
    this.mixingBag = mapTab.bag;
    this.pen = new PenExtras(state, mapTab, this.extras.blockUsage, this.actions, this);
    this.tools = new ToolExtras(state, mapTab, movementTab, this.extras.edgeResize);
    this.extras.edgeMenu.openResize = () => this.tools.openResize();
    // すべての設定（Phase5 #404）
    this.actions.register("opt.allSettings", async () => {
      const { AllSettingsDialog } = await import("../ui/settings/AllSettingsDialog");
      new AllSettingsDialog({
        state,
        actions: this.actions,
        menu: () => this.menuItems(),
        projectFs: () => (this.state.session?.projectDir ? this.state.session.files : null),
        reloadScriptConfig: () => this.scripts.attach(this.state.session),
      });
    });
    this.actions.register("opt.shortcuts", async () => {
      const { openShortcutDialog } = await import("../ui/settings/ShortcutDialog");
      openShortcutDialog((overrides) => {
        state.settings.update({ shortcuts: overrides });
        this.keymap.sync();
        state.setStatus(jaShortcutEdit.changed);
      });
    });
    this.timeOfDay = new TimeOfDayView(state, this.actions, { rebuildNeighbors: () => this.extras.neighbors.schedule(false) });
    this.toolbar.insertAfterSort(this.timeOfDay.select);
    this.aids = new ViewAids(state, { map: mapTab.view, movement: movementTab.view, event: eventTab.view }, movementTab, this.actions, {
      map: () => mapTab.painter.currentBrush(),
      movement: () => movementTab.painter.currentBrush(),
    });
    this.previewPlayer = new PreviewPlayer(state, this.aids, { map: mapTab.view, movement: movementTab.view, event: eventTab.view }, this.actions, this.files);
    this.playback = new PlaybackEntry(this);
    this.mapAnimations = new MapAnimations(state, this.gameClock, this.actions, () => this.previewPlayer.enabled);
    this.mapAnimations.onChange = () => this.previewPlayer.refresh();
    this.previewPlayer.onPlayback = (playback) => this.mapAnimations.followPlayback(playback?.frame ?? null);
    this.weather = new WeatherEntry(state, this.previewPlayer, this.gameClock, this.actions, () => this.playback.controller?.result?.markers ?? null);
    {
      const follow = this.previewPlayer.onPlayback;
      this.previewPlayer.onPlayback = (playback) => { follow?.(playback); this.weather.followPlayback(playback); };
    }
    this.follower = new FollowerEntry(state, this.previewPlayer, this.gameClock);
    this.npcMotion = new NpcMotion(state, { map: mapTab.view, movement: movementTab.view, event: eventTab.view }, this.previewPlayer, this.gameClock, this.actions, {
      selected: () => {
        const s = eventTab.selection;
        return s.kind === "person" ? state.map?.doc.events?.persons[s.index]?.localId ?? null : null;
      },
      onSelect: (listener) => eventTab.onSelect(listener),
    });
    const tabControl = new TabControl(
      [
        { id: "map", title: ja.tabMap, element: mapTab.element },
        { id: "movement", title: ja.tabMovement, element: movementTab.element },
        { id: "event", title: ja.tabEvents, element: eventTab.element },
        { id: "wild", title: ja.tabWild, element: new WildTab(state).element },
        { id: "header", title: ja.tabHeader, element: new HeaderTab(state, { openConnections: () => void this.openConnections(), openMap: (id) => void this.openMap(id), scripts: this.scripts, openResize: () => this.tools.openResize(), files: this.files }).element },
      ],
      (id) => state.setTab(id),
    );
    tabControl.show(state.tab);
    // 隠れているタブのマップ表示は、画素の領域を持たない（出たときに描き直す。Phase4 #318）
    const wakeVisibleTab = (): void => {
      for (const id of ["map", "movement", "event"] as const) this.tabs[id].view.setDormant(id !== state.tab);
    };
    wakeVisibleTab();

    this.left = document.createElement("aside");
    this.left.className = "left-panel";
    this.left.style.width = `${settings.data.leftWidth}px`;
    this.treeFilter = new MapTreeFilter(this.tree, () => this.state.session?.catalog ?? null);
    this.left.append(this.treeFilter.element, this.tree.element);
    this.views = new ViewFeatures({
      state,
      actions: this.actions,
      extras: this.extras,
      statusBar: this.statusBar,
      treeFilter: this.treeFilter,
      eventTab,
      tree: this.tree,
      mapTab,
      movementTab,
      files: this.files,
      isAutomation: () => this.automation,
    });
    // 人の数の上限の注意（Phase5 #400）
    this.statusBar.addSlot(new EventLimitNotice(state).element);
    const splitter = new Splitter(this.left, 120, (width) => settings.update({ leftWidth: width }));
    this.splitter = splitter;
    this.hint = document.createElement("p");
    this.hint.className = "drop-hint";
    this.hint.textContent = ja.dropHint;
    tabControl.element.append(this.hint);

    const body = document.createElement("main");
    body.className = "main-body";
    body.append(this.left, splitter.element, tabControl.element);
    // マップの外にイベントがあるときの帯（ツールバーの下。どのタブでも出す）
    this.outsideBar = new OutsideEventsBar(state);
    root.append(this.menu.element, this.toolbar.element, this.combo.element, this.outsideBar.element, body, this.statusBar.element);

    state.on("status", () => this.statusBar.render(state.status, state.statusInfo));
    state.on("tab", () => {
      tabControl.show(state.tab);
      wakeVisibleTab();
      const last = state.settings.data.last;
      if (last && state.map) state.settings.update({ last: { ...last, tab: state.tab } });
    });
    state.on("dirty", () => this.tree.refreshMarks());
    state.on("view", () => this.applyLayout());
    for (const topic of ["session", "map", "view"] as const) state.on(topic, () => this.toolbar.update());
    state.on("session", () => this.worldMap.sessionChanged());
    state.on("map", () => this.worldMap.mapChanged());
    this.statusBar.render(state.status);
    this.applyLayout();
    state.emit("view");
  }

  /** ドラッグ＆ドロップ、キー操作、終了の確認、自動操作を受け付け、起動引数の ROM を開く。 */
  async start(): Promise<void> {
    installShortcuts(this);
    installHistoryMouse(this.nav);
    // 起動引数と ROM は main.ts で先に読み始めている（Phase4 #318）
    const prefetch = takeStartupPrefetch();
    // 出来事の受け付けは互いに関わらないので、まとめて頼む（1 つずつ待つと、その分だけ起動が遅れる）
    const [args] = await Promise.all([
      prefetch?.args ?? invoke<StartupArgs>("startup_args"),
      this.worldMap.start(),
      // 外のエディタで .s を書き換えたかもしれないので、前面に戻ったらラベルの一覧を読み直す
      // 外で maps\ などを書き換えたかもしれないので、読み直すか聞く（Phase5 #404）
      getCurrentWindow().listen("tauri://focus", () => {
        this.scripts.files.forget();
        this.watcher.onFocus();
      }),
      getCurrentWebview().onDragDropEvent((event) => {
        const p = event.payload;
        this.root.classList.toggle("dragging", p.type === "enter" || p.type === "over");
        if (p.type === "drop") void this.opener.drop(p.paths);
      }),
      getCurrentWindow().onCloseRequested(async (event) => {
        if (this.closing) return;
        if (!(await this.confirmScriptEditor()) || !(await this.confirmDiscard())) event.preventDefault();
        else await this.state.settings.flush();
      }),
    ]);
    this.automation = args.automation !== null;
    this.profileDir = args.profile;
    // 自動操作の入口のコードは、自動操作で起動したときだけ読み込む（通常の起動では読まない）。
    if (args.automation) await (await import("./automation")).startAutomation(this);
    else await keepWindowPlacement(this.state.settings);
    timings.mark("started");
    // MCP の窓口（#521）。設定でオンにしているときだけ開く（起動の時間に入れないよう待たない）
    void this.mcp.startIfEnabled();
    // 起動引数の ROM は、--project が無ければ記録済みの組のフォルダで開く（ダイアログは出さない）
    if (args.rom) {
      // 先に読んだバイト列は、対応している ROM のときだけ使う（違えば読み直して、いつもどおりエラーを出す）
      const pre = await prefetch?.rom;
      const bytes = pre && pre.path === args.rom && ProjectSession.isSupported(pre.bytes) ? pre.bytes : undefined;
      await this.opener.openSession(args.rom, args.project ?? this.opener.recordedProject(args.rom), bytes ? { bytes } : {});
    }
  }

  // ---- 開く ----

  /** 開いたセッションを画面に付ける（SessionOpener が開けたときに呼ぶ）。前のセッションの購読はやめる。 */
  async attachSession(session: ProjectSession, rom: string): Promise<void> {
    const state = this.state;
    this.unsubscribeBus?.();
    state.session = session;
    state.map = null;
    state.mapImage = null;
    state.dirty = new Set();
    state.history.clear();
    this.unsubscribeBus = session.bus.subscribe((e) => this.changes.onCommand(e));
    this.tree.clear();
    this.rebuildTree();
    this.hint.hidden = true;
    state.settings.addRecent({ rom, project: session.projectDir });
    void this.system.updateRomShortcut(rom);
    state.emit("session");
    state.emit("map");
    await this.setTitle(null);
    state.setStatus(ja.statusRomLoaded, "");
  }

  // ---- マップ ----

  /** マップを開いて表示する。 */
  /** マップを開く（今のマップを戻るの履歴に積む。#237）。 */
  async openMap(id: MapId): Promise<void> {
    await this.showMap(id, "visit");
  }

  /** マップを開く。`nav` が `visit` なら今のマップを戻るの履歴に積む。戻る・進むで開くときは `history`。開けたら true。 */
  private async showMap(id: MapId, nav: "visit" | "history"): Promise<boolean> {
    const state = this.state;
    const session = state.session;
    if (!session) return false;
    const start = performance.now();
    timings.lastMapSwitchStart = start;
    // 描いた直後に切り替えたときも、前のマップの未出力の印をすぐ付ける（待っている確かめを先に済ませる。#406）
    this.changes.flushDirty();
    try {
      const map = await session.openMap(id);
      if (this.loadFailures.delete(`${id.bank}.${id.map}`)) this.tree.refreshMarks();
      if (nav === "visit") state.history.visit(state.map?.id ?? null, id);
      state.map = map;
      state.mapImage = new MapImage(map.doc.grid, map.tiles, map.doc.header.mapType);
      state.emit("map");
      if (isWorkMapId(id)) {
        // 作業用のマップ（新規作成・.map）は一覧に無い。AdvanceMap と同じく一覧の選択とステータスバーは変えず、
        // 題名は .map から開いたときだけ「ZigzaguMap - <拡張子を除いたパス>」にする。
        const path = session.project.workMapInfo(id)?.path;
        if (path) await this.setRawTitle(`${ja.appTitle} - ${path.replace(/\.[^.\\/]*$/, "")}`);
        timings.lastMapSwitchMs = performance.now() - start;
        return true;
      }
      this.tree.setOpened(id);
      this.combo.setOpened(id);
      timings.mark("mapShown");
      timings.lastMapSwitchMs = performance.now() - start;
      // 前のマップの画像やタイルセットのごみを、操作が落ち着いてから片付ける（メモリを 150MB 以下に保つ）
      scheduleIdleGc();
      state.setStatus(ja.statusMapLoaded(id.bank, id.map));
      state.settings.update({ last: { rom: session.romPath, bank: id.bank, map: id.map, tab: state.tab } });
      await this.setTitle(map.doc.mapNameText() ?? ja.noName);
      return true;
    } catch (e) {
      this.loadFailures.add(`${id.bank}.${id.map}`);
      this.tree.refreshMarks();
      this.showError(e);
      return false;
    }
  }

  /** コネクションマネージャーの別ウィンドウの受け手（作っていなければ作る。#561）。 */
  connectionHost(): Promise<ConnectionHost> {
    return (this.connectionsValue ??= import("../windows/connection/ConnectionHost").then(({ ConnectionHost }) =>
      ConnectionHost.create(this.state, async (id) => {
        await this.openMap(id);
      }),
    ));
  }

  /** コネクションマネージャーを開く（別ウィンドウ。初めて開くときに読み込む。#561）。 */
  async openConnections(): Promise<void> {
    await (await this.connectionHost()).open();
  }

  /** 表示 > 移動エリアの設定の透明度。スライダーの小窓を開く（初めて開くときに読み込む）。 */
  async openOpacity(): Promise<void> {
    if (!this.opacityPopup) {
      const { OpacityPopup } = await import("../ui/view/OpacityPopup");
      this.opacityPopup = new OpacityPopup(this.state);
    }
    this.opacityPopup.open();
  }

  // ---- 編集 ----

  /** 元に戻す（隣のマップの読み込みを待っている描画があれば、それが済んでから。#574）。 */
  undo(): void {
    this.afterPainting((bus) => {
      if (!bus.undo()) this.state.setStatus(ja.nothingToUndo);
    });
  }

  /** やり直す（隣のマップの読み込みを待っている描画があれば、それが済んでから。#574）。 */
  redo(): void {
    this.afterPainting((bus) => {
      if (!bus.redo()) this.state.setStatus(ja.nothingToRedo);
    });
  }

  /**
   * 今のセッションの履歴を、読み込みを待っている描画（`MapExtras.afterPainting`）のあとで動かす。待つものが無ければすぐ。
   * 待つ間に ROM を開き直したら何もしない。
   */
  private afterPainting(step: (bus: CommandBus) => void): void {
    const session = this.state.session;
    if (!session) return;
    const r = this.extras.afterPainting(() => {
      if (this.state.session === session) step(session.bus);
    });
    if (r instanceof Promise) r.catch((e: unknown) => this.showError(e));
  }

  /** マップ一覧を作り直す（マップを加えた・取り消した・差し替えたとき、マップファイルを登録したとき）。 */
  async refreshMapList(): Promise<void> {
    const session = this.state.session;
    if (!session) return;
    await session.refreshCatalog();
    if (this.state.session !== session) return;
    this.rebuildTree();
    const current = this.state.map;
    if (current && !isWorkMapId(current.id)) {
      this.tree.setOpened(current.id);
      this.combo.setOpened(current.id);
    }
    this.changes.checkDirty(true);
  }

  // ---- 出力 ----

  /** 変更のあったマップを出力する。フォルダが無いとき（素の ROM）か `chooseFolder` なら選ばせる。 */
  async exportMaps(chooseFolder: boolean, dir?: string): Promise<boolean> {
    const session = this.state.session;
    if (!session) return false;
    let target = dir;
    if (target === undefined && (chooseFolder || !session.projectDir)) {
      const picked = await this.files.folder(ja.exportFolderTitle);
      if (!picked) return false;
      target = picked;
    }
    try {
      // ひな形などの書き足しが済んでから書く
      await this.scripts.settle();
      const result = await session.export(target);
      if (target !== undefined) this.state.settings.addRecent({ rom: session.romPath, project: session.projectDir });
      this.changes.checkDirty(true);
      this.state.setStatus(ja.exported(result.written.length, result.removed.length));
      return true;
    } catch (e) {
      this.showError(e);
      return false;
    }
  }

  /** 未出力の変更があれば「出力しますか」と聞く。続けてよければ true。 */
  async confirmDiscard(): Promise<boolean> {
    if (!this.hasUnexportedChanges()) return true;
    const answer = await messageBox(ja.question, ja.saveChanges, "warning", "yesNoCancel");
    if (answer === "cancel") return false;
    if (answer === "yes") return this.exportMaps(false);
    return true;
  }

  /** 未出力の変更があるか（`confirmDiscard` が聞くかどうか）。 */
  hasUnexportedChanges(): boolean {
    const session = this.state.session;
    return session !== null && (session.modifiedMaps().length > 0 || session.hasUnsavedChanges() || session.isRegionMapModified());
  }

  /** イベントタブで選んでいるイベントを削除する（Delete キー。「イベントの削除」ボタンと同じ）。 */
  deleteSelectedEvent(): void {
    this.eventTab.removeSelected();
  }

  /** イベントタブで選んでいるイベントを複製する（Ctrl+D。#399）。 */
  /** イベントタブのコピー・切り取り・貼り付け（#519。Ctrl+C・X・V）。 */
  eventClipboard(action: "copy" | "cut" | "paste"): void {
    const clipboard = this.eventTab.clipboard;
    if (action === "copy") clipboard.copy();
    else if (action === "cut") clipboard.cut();
    else clipboard.startPaste();
  }

  duplicateSelectedEvents(): void {
    this.eventTab.duplicateSelected();
  }

  /** イベントタブでイベントを選ぶ（ひな形を置いたあと）。 */
  eventTabSelect(kind: "person" | "sign" | "trap", index: number): void {
    this.eventTab.select(kind, index);
  }
  eventTabSelection() { return this.eventTab.selection; }

  /** スクリプトエディタの窓口（初めて呼ばれたときに読み込む）。 */
  scriptHost(): Promise<ScriptHost> {
    return this.scriptEditor.host();
  }

  /** スクリプトエディタの窓口（読み込み済みのときだけ。まだなら null）。 */
  scriptHostIfLoaded(): Promise<ScriptHost | null> {
    return this.scriptEditor.hostIfLoaded();
  }

  /** スクリプトエディタに未保存のファイルがあれば「保存しますか？」と聞く。続けてよければ true。 */
  confirmScriptEditor(): Promise<boolean> {
    return this.scriptEditor.confirmUnsaved();
  }

  /** スクリプトエディタの未保存のファイルの数（聞かずに調べる。自動操作の `open`）。 */
  scriptEditorDirtyCount(): Promise<number> {
    return this.scriptEditor.dirtyCount();
  }

  /** ツール > ワールドマップエディター（Ctrl+W）。別ウィンドウで開く。 */
  async openWorldMap(): Promise<void> {
    if (this.state.session) await openWorldMapWindow(ja.worldMapEditor);
  }

  async exit(): Promise<void> {
    if (!(await this.confirmScriptEditor()) || !(await this.confirmDiscard())) return;
    await this.state.settings.flush();
    this.closing = true;
    await getCurrentWindow().destroy();
  }

  // ---- 設定 ----

  /** 左の欄の幅を変える（分割バーを動かしたときと同じ。決まった幅を返す）。 */
  setLeftWidth(width: number): number {
    return this.splitter.setWidth(width);
  }

  setSort(mode: number): void {
    this.state.settings.update({ sortMode: mode });
    this.rebuildTree();
    this.toolbar.update();
  }

  /** 個人設定のテーマを画面に当てる（自動操作の `setting` で値だけ変えたとき用。変わっていなければ何もしない）。 */
  syncTheme(): void {
    this.theme.sync();
  }

  changeSetting(patch: Partial<SettingsData>): void {
    this.state.settings.update(patch);
    this.state.emit("view");
    this.state.emit("recent");
  }

  /** ツール > 画像の保存（3 種）。 */
  async saveImage(kind: ImageKind): Promise<void> {
    const path = await new ImageExport(this.state, this.files, () => this.eventTab.exportOverlay()).save(kind);
    if (path) this.state.setStatus(ja.imageSaved(path));
  }

  /** 別ウィンドウ（ブロックエディタなど）を開く。窓口のコードは初めて開くときに読み込む。 */
  async openToolWindow(kind: "block-editor" | "transplant"): Promise<void> {
    const { ToolWindowHost } = await import("../windows/ToolWindowHost");
    await (await ToolWindowHost.get(this)).open(kind);
  }

  // ---- 内部 ----

  /** メニューの全項目（今の状態で。メニューバーと自動操作の `menu.list` が使う）。 */
  menuItems(): MenuItem[] {
    return buildMenu(recentMenuItems(this.state.settings.data), this.views?.userScripts.menuItems() ?? []);
  }

  private rebuildTree(): void {
    const session = this.state.session;
    if (!session) return;
    const s = this.state.settings.data;
    this.tree.show(buildMapTree(session.catalog, s.sortMode, s.mapFiles));
    if (this.state.settings.data.comboBox) this.combo.show(comboGroups(session.catalog));
  }

  /** ツールバーの表示と、左の一覧かコンボボックスかの切り替え。 */
  private applyLayout(): void {
    const s = this.state.settings.data;
    this.toolbar.setVisible(s.showToolbar);
    const comboMode = s.comboBox;
    if (comboMode && this.combo.element.hidden && this.state.session) {
      this.combo.show(comboGroups(this.state.session.catalog));
      this.combo.setOpened(this.state.map?.id ?? null);
    }
    this.combo.setVisible(comboMode);
    this.left.hidden = comboMode;
    this.splitter.element.hidden = comboMode;
  }

  private async setTitle(mapName: string | null): Promise<void> {
    const map = this.state.map;
    // AdvanceMap と同じく、一覧で選んでいる項目の文字列（補足を含む）を使う。
    const item = map ? (this.tree.openedLabel() ?? (mapName ? ja.mapItem(mapName, "", map.id.bank, map.id.map) : null)) : null;
    await this.setRawTitle(item ? ja.windowTitle(item) : ja.appTitle);
  }

  private async setRawTitle(title: string): Promise<void> {
    document.title = title;
    await getCurrentWindow()
      .setTitle(title)
      .catch(() => undefined);
  }

  showError(e: unknown): void {
    this.state.setStatus(ja.error(errorText(e)), undefined, true);
  }
}
