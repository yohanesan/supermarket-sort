import {
    _decorator, AudioClip, AudioSource, BlockInputEvents, Color, Component, EventTouch,
    Graphics, JsonAsset, Label, Node, Rect, ResolutionPolicy, Size, Sprite, SpriteFrame, Texture2D,
    Tween, UIOpacity, UITransform, Vec3, resources, tween, view,
} from 'cc';
import { ShopRules } from './ShopRules';
import type { Goal, Level, Product, ProductKind } from './ShopRules';

const { ccclass } = _decorator;
const WIDTH = 720;
const HEIGHT = 1280;
const INK = '#462a1d';
const CREAM = '#fff0d0';
const GOLD = '#efc78b';
const SAGE = '#dae1ae';
const TRAY_Y = 314;
const IDLE_HINT_SECONDS = 8;
const LEVEL_PATHS = ['levels/lesson', 'levels/restock', 'levels/inventory'];
const KINDS: ProductKind[] = ['chips', 'soda_can', 'candy', 'toy_car', 'spiral_notebook', 'ice_pop', 'soap'];
const EFFECTS = ['box', 'box_full', 'tray', 'blocked', 'clear', 'reward', 'tap'] as const;
type Effect = typeof EFFECTS[number];
interface RetroAsset {
    id: string;
    hitRows: number[];
}

interface RetroFrames {
    item: SpriteFrame;
    outline: SpriteFrame;
    hitRows: number[];
}

// Approximate the opaque silhouette in sprite-local coordinates.
const HIT_SIZE: Record<ProductKind, [number, number]> = {
    chips: [0.74, 0.86],
    soda_can: [0.54, 0.85],
    candy: [0.82, 0.64],
    toy_car: [0.86, 0.65],
    spiral_notebook: [0.67, 0.85],
    ice_pop: [0.65, 0.86],
    soap: [0.86, 0.58],
};

@ccclass('ShopGame')
export class ShopGame extends Component {
    private rules!: ShopRules;
    private levels: Level[] = [];
    private levelIndex = 0;
    private readonly frames = new Map<ProductKind, SpriteFrame[]>();
    private readonly retroFrames = new Map<string, RetroFrames>();
    private boxFrames: SpriteFrame[] = [];
    private restockBanner!: SpriteFrame;
    private tutorialHand!: SpriteFrame;
    private absorbGlove!: SpriteFrame;
    private outlineFrames: SpriteFrame[][] = [];
    private readonly sounds = new Map<Effect, AudioClip>();
    private readonly products = new Map<string, Node>();
    private readonly slotIcons: Node[] = [];
    private readonly countLabels = new Map<number, Label>();
    private readonly drawnGoals: Array<Goal | null | undefined> = [];
    private readonly boxes: Node[] = [];
    private readonly controls: Node[] = [];
    private audio!: AudioSource;
    private music!: AudioSource;
    private musicEnabled = true;
    private musicStarted = false;
    private board!: Node;
    private hud!: Node;
    private flights!: Node;
    private hintLayer!: Node;
    private tutorialLayer!: Node;
    private status!: Label;
    private popup: Node | null = null;
    private intro: Node | null = null;
    private moving = false;
    private muted = false;
    private idleSeconds = 0;
    private idleHintShown = false;

    private get level(): Level { return this.levels[this.levelIndex]; }

    update(deltaTime: number): void {
        if (!this.rules || this.moving || this.popup || this.intro || this.idleHintShown ||
            this.tutorialLayer.children.length || this.hintLayer.children.length) return;
        this.idleSeconds += deltaTime;
        if (this.idleSeconds < IDLE_HINT_SECONDS) return;
        this.idleHintShown = true;
        const target = this.rules.directHint();
        if (target) this.highlight(target, true);
    }

    async start(): Promise<void> {
        view.setDesignResolutionSize(WIDTH, HEIGHT, ResolutionPolicy.SHOW_ALL);
        this.audio = this.node.addComponent(AudioSource);
        this.music = this.node.addComponent(AudioSource);
        this.music.playOnAwake = false;
        this.music.loop = true;
        this.music.volume = 0.28;
        const loading = this.label(this.node, '正在摆放商品…', 360, 640, 550, 60, 30, CREAM);
        try {
            const [levels, background, outlines, bins, banner, hand, glove] = await Promise.all([
                Promise.all(LEVEL_PATHS.map(path => this.loadJson<Level>(path))),
                this.loadTexture('art/backgrounds/shop'),
                this.loadTexture('art/items/outline'),
                this.loadTexture('art/ui/sorting_bins'),
                this.loadTexture('art/ui/restock_challenge'),
                this.loadTexture('art/ui/tutorial_hand'),
                this.loadTexture('art/ui/absorb_glove'),
                this.loadRetro(),
                this.loadMusic(),
                ...KINDS.map(kind => this.loadSheet(kind)),
                ...EFFECTS.map(effect => this.loadSound(effect)),
            ]);
            this.levels = levels;
            this.restockBanner = this.frame(banner, 0, 0, banner.width, banner.height);
            this.tutorialHand = this.frame(hand, 0, 0, hand.width, hand.height);
            this.absorbGlove = this.frame(glove, 0, 0, glove.width, glove.height);
            this.boxFrames = Array.from({ length: 3 }, (_, index) => this.frame(bins, index * 224, 0, 224, 160));
            this.outlineFrames = KINDS.map((_, row) => Array.from({ length: 6 }, (_, col) =>
                this.frame(outlines, col * 128, row * 128, 128)));
            const backdrop = new SpriteFrame();
            backdrop.texture = background;
            backdrop.packable = false;
            this.image(this.node, backdrop, 360, 640, WIDTH, HEIGHT);
            this.board = this.layer('促销台');
            this.hintLayer = this.layer('提示');
            this.hud = this.layer('界面');
            this.flights = this.layer('归位动画');
            this.tutorialLayer = this.layer('手指引导');
            this.board.on(Node.EventType.TOUCH_END, this.boardTouch, this);
            loading.node.destroy();
            this.restart();
        } catch (error) {
            loading.string = '商品载入失败，请重新打开原型';
            console.error(error);
        }
    }

    private restart(): void {
        this.resetIdle();
        this.closeIntro();
        this.closePopup();
        this.clearChildren(this.board);
        this.clearChildren(this.hud);
        this.clearChildren(this.flights);
        this.clearChildren(this.hintLayer);
        this.clearChildren(this.tutorialLayer);
        this.products.clear();
        this.slotIcons.length = 0;
        this.countLabels.clear();
        this.drawnGoals.length = 0;
        this.boxes.length = 0;
        this.controls.length = 0;
        this.moving = false;
        this.rules = new ShopRules(this.level);
        for (const item of this.level.items) {
            const node = this.itemSprite(this.board, item, item.x, item.y, item.size);
            node.name = item.id;
            node.angle = item.angle;
            this.products.set(item.id, node);
        }
        this.drawHud();
        this.note(this.levelIndex === 0 ? '点击商品归类 · 被压住的商品要后整理' : '暂存格有限，尽量先整理能归箱的商品');
        this.showFirstTap();
    }

    private drawHud(): void {
        this.panel(this.hud, 360, 48, 724, 100, 0, '#f7dcb0', INK);
        this.panel(this.hud, 360, 46, 330, 60, 28, CREAM, INK);
        this.label(this.hud, this.level.title, 360, 46, 318, 58, 38, INK);
        this.button(this.hud, '⚙', 51, 46, 66, 64, CREAM, () => this.settings(), 34);
        this.button(this.hud, '提示', 663, 46, 76, 60, CREAM, () => this.hint(), 25);

        this.level.goals.forEach((goal, index) => {
            this.boxes.push(this.layer(goal.title, this.hud));
            this.drawBox(index);
        });

        this.panel(this.hud, 360, TRAY_Y, 644, 88, 19, GOLD, INK);
        for (let slot = 0; slot < this.level.freeSlots + this.level.extraSlots; slot++) {
            const parent = this.layer(`暂存格 ${slot + 1}`, this.hud);
            this.controls.push(parent);
            this.slotIcons.push(this.layer(`暂存商品 ${slot + 1}`, this.hud));
        }
        this.drawTray();

        this.panel(this.hud, 360, 1243, 620, 56, 24, '#fff0d0ee', INK);
        this.status = this.label(this.hud, '', 360, 1243, 590, 51, 24, INK);

        const absorbButton = this.layer('隔空吸纳按钮', this.hud);
        this.image(absorbButton, this.absorbGlove, 360, 1140, 91, 91);
        this.panel(absorbButton, 360, 1191, 155, 41, 12, '#543827', INK, 3);
        this.panel(absorbButton, 360, 1187, 155, 41, 12, CREAM, INK, 3);
        this.label(absorbButton, '隔空吸纳', 349, 1186, 108, 36, 25, INK);
        this.video(absorbButton, 415, 1187, 20, '#5b744c', CREAM);
        this.tapArea(absorbButton, 360, 1140, 76, 76, () => this.requestAbsorb());
        this.tapArea(absorbButton, 360, 1188, 155, 44, () => this.requestAbsorb());
    }

    private drawBox(index: number): void {
        const group = this.boxes[index];
        this.clearChildren(group);
        const x = this.boxX(index);
        const box = this.rules.boxes[index];
        const goal = this.rules.activeGoal(index);
        const locked = box.locked;
        this.drawnGoals[index] = locked ? null : goal;
        this.countLabels.delete(index);
        this.image(group, this.boxFrames[locked ? 1 : goal ? 0 : 2], x, 180, 211, 151);
        if (locked) {
            this.video(group, x, 187, 30, CREAM, INK);
            this.label(group, '广告解锁', x, 221, 146, 31, 24, CREAM);
            this.tapArea(group, x, 181, 190, 136, () => this.reward('box', index));
            return;
        }
        if (!goal) {
            this.label(group, '已整理', x, 193, 172, 52, 31, INK);
            return;
        }
        this.label(group, goal.title, x, 189, 150, 39, 30, INK);
        this.panel(group, x, 226, 106, 28, 13, this.level.goals[index].locked ? SAGE : GOLD, null);
        this.countLabels.set(index, this.label(group, `${box.count}/${goal.need}`, x, 226, 102, 27, 22, INK));
    }

    private drawTray(): void {
        const total = this.level.freeSlots + this.level.extraSlots;
        for (let slot = 0; slot < total; slot++) {
            const locked = slot >= this.rules.capacity;
            const x = this.slotX(slot);
            const control = this.controls[slot];
            this.clearChildren(control);
            this.clearChildren(this.slotIcons[slot]);
            this.panel(control, x, TRAY_Y, 76, 66, 12, locked ? '#6a432c' : '#fff3d7', INK, 3);
            if (locked) {
                this.video(control, x, TRAY_Y, 30, CREAM, INK);
                this.tapArea(control, x, TRAY_Y, 76, 66, () => this.reward('slot'));
            } else {
                const product = this.level.items.find(item => item.id === this.rules.tray[slot]);
                if (product) this.itemSprite(this.slotIcons[slot], product, x, TRAY_Y, 60);
            }
        }
    }

    private boardTouch(event: EventTouch): void {
        this.resetIdle();
        if (this.popup || this.moving || event.getUIStartLocation().subtract(event.getUILocation()).length() > 26) return;
        this.startMusic();
        const point = event.getUILocation();
        const world = new Vec3(point.x, point.y);
        for (let index = this.level.items.length - 1; index >= 0; index--) {
            const item = this.level.items[index];
            const node = this.products.get(item.id);
            if (!node || !this.rules.scene.has(item.id)) continue;
            const local = node.getComponent(UITransform)!.convertToNodeSpaceAR(world);
            if (this.hitProduct(item, local)) {
                this.pick(item, node);
                return;
            }
        }
    }

    private hitProduct(item: Product, local: Vec3): boolean {
        const retro = item.retro ? this.retroFrames.get(item.retro) : undefined;
        if (retro) {
            const x = Math.floor((local.x / item.size + 0.5) * 32);
            const y = Math.floor((0.5 - local.y / item.size) * 32);
            return x >= 0 && x < 32 && y >= 0 && y < 32 && ((retro.hitRows[y] >>> x) & 1) !== 0;
        }
        const [width, height] = HIT_SIZE[item.kind];
        return Math.abs(local.x) * 2 <= item.size * width && Math.abs(local.y) * 2 <= item.size * height;
    }

    private pick(item: Product, node: Node): void {
        const beforeTray = this.rules.tray.length;
        const completedBefore = this.rules.completedGoals;
        const move = this.rules.move(item.id);
        this.clearChildren(this.hintLayer);
        if (move.type === 'blocked') {
            this.play('blocked');
            let top = move.blocker;
            while (this.rules.blocker(top)) top = this.rules.blocker(top)!;
            this.highlight(top);
            this.note('先移走压在上面的商品');
            return;
        }
        if (move.type === 'full') {
            this.checkEnd();
            return;
        }
        if (move.type !== 'box' && move.type !== 'tray') return;
        this.clearChildren(this.tutorialLayer);
        const toBox = move.type === 'box';
        const boxIndex = move.type === 'box' ? move.index : -1;
        const end = this.point(move.type === 'tray' ? this.slotX(move.slot) : this.boxX(boxIndex), toBox ? 148 : TRAY_Y);
        this.products.delete(item.id);
        node.setParent(this.flights);
        this.moving = true;
        this.play(toBox ? 'box' : 'tray');
        tween(node)
            .to(0.27, { position: end, scale: new Vec3(toBox ? 0.13 : 0.31, toBox ? 0.13 : 0.31, 1), angle: 0 },
                { easing: 'cubicOut' })
            .call(() => {
                node.active = false;
                node.destroy();
                this.moving = false;
                const advanced = toBox && this.drawnGoals[boxIndex] !== this.rules.activeGoal(boxIndex);
                this.refresh();
                if (toBox) {
                    const label = this.countLabels.get(boxIndex);
                    if (label) tween(label.node).to(0.06, { scale: new Vec3(1.13, 1.13, 1) })
                        .to(0.12, { scale: new Vec3(1, 1, 1) }).start();
                }
                const next = advanced ? this.rules.activeGoal(boxIndex) : undefined;
                const recovered = beforeTray - this.rules.tray.length;
                if (next) {
                    this.note(recovered > 0 ? `新目标：${next.title} · 回收了 ${recovered} 件暂存商品` : `新目标：${next.title}`);
                } else if (advanced && recovered > 0) {
                    this.note(`回收了 ${recovered} 件暂存商品 · 此箱整理完成`);
                } else {
                    this.note(toBox ? '已归箱，继续整理吧' : `已放入暂存格 · 剩余 ${this.rules.capacity - this.rules.tray.length} 格`);
                }
                this.checkEnd(completedBefore);
            }).start();
    }

    private refresh(): void {
        this.rules.boxes.forEach((box, index) => {
            const goal = this.rules.activeGoal(index);
            if (this.drawnGoals[index] !== (box.locked ? null : goal)) this.drawBox(index);
            else if (goal) this.countLabels.get(index)!.string = `${box.count}/${goal.need}`;
        });
        this.drawTray();
    }

    private slotX(slot: number): number { return 360 + (slot - 3) * 85; }

    private boxX(index: number): number {
        const count = this.level.goals.length;
        const spacing = count === 2 ? 270 : 216;
        return 360 + (index - (count - 1) / 2) * spacing;
    }

    private checkEnd(completedBefore = this.rules.completedGoals): void {
        const boxFilled = this.rules.completedGoals > completedBefore;
        if (boxFilled) this.play('box_full');
        const outcome = this.rules.outcome();
        if (outcome === 'playing') return;
        if (outcome === 'cleared') {
            if (boxFilled) {
                const rules = this.rules;
                this.scheduleOnce(() => {
                    if (this.rules === rules) this.play('clear');
                }, 0.42);
            } else {
                this.play('clear');
            }
            const actions: Array<[string, () => void]> = [['再玩一次', () => this.restart()]];
            if (this.levelIndex + 1 < this.levels.length) {
                actions.unshift(['下一关', () => this.startLevel(this.levelIndex + 1)]);
            }
            this.dialog('整理完成', '所有商品都归箱了！', actions);
        } else {
            this.play('blocked');
            this.dialog('整理失败', this.rules.trayFull ? '暂存格已满，请重新整理' : '调整搬运顺序，再试一次吧',
                [['重新整理', () => this.restart()]]);
        }
    }

    private requestAbsorb(): void {
        if (this.moving || this.popup || this.intro) return;
        if (!this.rules.canAbsorb()) {
            this.note('桌面上暂时没有符合箱子需求的商品');
            return;
        }
        this.dialog('隔空吸纳', '看一次广告，各箱从桌面吸纳一件，无视遮挡', [
            ['模拟观看完成', () => {
                this.closePopup();
                this.absorbProducts();
            }],
            ['取消', () => this.closePopup()],
        ]);
    }

    private absorbProducts(): void {
        const completedBefore = this.rules.completedGoals;
        const pickups = this.rules.absorb();
        if (pickups.length === 0) return;
        this.clearChildren(this.hintLayer);
        this.clearChildren(this.tutorialLayer);
        this.moving = true;
        this.play('reward');
        let pending = pickups.length;
        for (const { id, index } of pickups) {
            const node = this.products.get(id)!;
            this.products.delete(id);
            node.setParent(this.flights);
            tween(node)
                .to(0.10, { scale: new Vec3(1.12, 1.12, 1) })
                .to(0.33, { position: this.point(this.boxX(index), 148), scale: new Vec3(0.13, 0.13, 1), angle: 0 },
                    { easing: 'cubicIn' })
                .call(() => {
                    node.active = false;
                    node.destroy();
                    if (--pending > 0) return;
                    this.moving = false;
                    this.refresh();
                    if (this.rules.completedGoals === completedBefore) this.play('box');
                    this.note(`隔空吸纳了 ${pickups.length} 件商品`);
                    this.checkEnd(completedBefore);
                }).start();
        }
    }

    private reward(type: 'slot' | 'box', index = -1): void {
        if (this.moving) return;
        if (type === 'slot' && !this.rules.canExpand) return;
        const title = this.level.goals[index]?.title;
        if (type === 'box' && !this.rules.canUnlock(index)) {
            if (this.rules.boxes[index]?.locked) this.note(`本关${title}已全部归箱`);
            return;
        }
        this.dialog('模拟激励视频', type === 'slot' ? '完成后增加 1 个暂存格' : `解锁${title}箱并收回暂存的${title}`, [
            ['模拟观看完成', () => {
                this.closePopup();
                const completedBefore = this.rules.completedGoals;
                if (type === 'slot') {
                    this.rules.expand();
                    this.note('暂存格已增加 1 格');
                } else {
                    const recovered = this.rules.unlock(index);
                    this.note(recovered ? `已归箱 ${recovered} 件暂存商品` : `${title}箱已解锁`);
                }
                if (this.rules.completedGoals === completedBefore) this.play('reward');
                this.refresh();
                this.checkEnd(completedBefore);
            }],
            ['取消', () => { this.closePopup(); this.checkEnd(); }],
        ]);
    }

    private settings(): void {
        if (this.popup || this.moving) return;
        this.play('tap');
        this.dialog('设置', '超市整理', [
            [this.muted ? '开启音效' : '关闭音效', () => {
                this.muted = !this.muted;
                this.closePopup();
                this.settings();
            }],
            [this.musicEnabled ? '关闭音乐' : '开启音乐', () => {
                this.musicEnabled = !this.musicEnabled;
                if (this.musicEnabled) this.startMusic();
                else {
                    this.music.pause();
                    this.musicStarted = false;
                }
                this.closePopup();
                this.settings();
            }],
            ['重新整理', () => this.restart()],
            ['选择关卡', () => this.chooseLevel()],
            ['继续整理', () => this.closePopup()],
        ]);
    }

    private chooseLevel(): void {
        const actions: Array<[string, () => void]> = this.levels.map((level, index) =>
            [`第 ${index + 1} 关 · ${level.title}`, () => this.startLevel(index)]);
        actions.push(['返回设置', () => {
            this.closePopup();
            this.settings();
        }]);
        this.dialog('选择关卡', '选择一个促销台开始整理', actions);
    }

    private startLevel(index: number): void {
        this.levelIndex = index;
        this.restart();
        if (index === 1) this.showRestockIntro();
    }

    private showRestockIntro(): void {
        const overlay = this.layer('补货挑战入场');
        this.intro = overlay;
        overlay.addComponent(BlockInputEvents);
        overlay.on(Node.EventType.TOUCH_END, () => this.closeIntro());

        const shade = this.panel(overlay, 360, 640, WIDTH + 2, HEIGHT + 2, 0, '#33211780', null);
        const veil = shade.addComponent(UIOpacity);
        veil.opacity = 0;
        tween(veil).to(0.28, { opacity: 255 }).start();

        const card = this.layer('促销牌', overlay);
        const frame = this.restockBanner;
        const width = 688;
        const height = width * frame.rect.height / frame.rect.width;
        this.image(card, frame, 360, 640, width, height);
        const title = this.label(card, '补货挑战！', 360, 640 + height * 0.17, 560, 95, 66, '#fff0cf');
        title.enableOutline = true;
        title.outlineColor = this.color('#562c20');
        title.outlineWidth = 5;
        this.label(card, `${this.level.items.length} 件商品，${this.level.freeSlots} 格暂存够用吗？`,
            360, 640 + height * 0.35, 550, 48, 28, '#ffe4a5');

        card.setPosition(this.point(-360, 625));
        card.angle = 6;
        tween(card)
            .to(0.43, { position: this.point(360, 625), angle: 0 }, { easing: 'backOut' })
            .call(() => this.play('reward'))
            .delay(1.35)
            .call(() => tween(veil).to(0.28, { opacity: 0 }).start())
            .to(0.33, { position: this.point(1090, 605), angle: -5 }, { easing: 'cubicIn' })
            .call(() => this.closeIntro())
            .start();
    }

    private closeIntro(): void {
        if (!this.intro) return;
        const overlay = this.intro;
        this.intro = null;
        this.clearChildren(overlay);
        overlay.active = false;
        overlay.destroy();
    }

    private hint(): void {
        if (this.popup || this.moving) return;
        const id = this.rules.hint();
        if (!id) {
            this.checkEnd();
            return;
        }
        this.play('tap');
        this.highlight(id);
        const item = this.level.items.find(candidate => candidate.id === id)!;
        this.note(this.rules.accepts(item.category) ? '高亮商品可以直接归箱' : '先搬走高亮商品，露出下面的目标');
    }

    private showFirstTap(): void {
        const item = this.level.items.find(product => product.id === this.level.tutorial);
        if (!item) return;
        this.highlight(item.id);
        this.note('点击手指指向的商品，把它归到对应的箱子');
        const x = item.x + 54;
        const y = item.y + 52;
        const hand = this.image(this.tutorialLayer, this.tutorialHand, x, y, 134, 134);
        tween(hand)
            .to(0.38, { position: this.point(x + 17, y + 20) }, { easing: 'sineInOut' })
            .to(0.27, { position: this.point(x, y) }, { easing: 'sineInOut' })
            .delay(0.25)
            .union()
            .repeatForever()
            .start();
    }

    private resetIdle(): void {
        this.idleSeconds = 0;
        if (this.idleHintShown) this.clearChildren(this.hintLayer);
        this.idleHintShown = false;
    }

    private highlight(id: string, quiet = false): void {
        this.clearChildren(this.hintLayer);
        const item = this.level.items.find(candidate => candidate.id === id);
        if (!item) return;
        const retro = item.retro ? this.retroFrames.get(item.retro) : undefined;
        const frame = retro?.outline ?? this.outlineFrames[KINDS.indexOf(item.kind)][item.variant];
        const node = this.image(this.hintLayer, frame, item.x, item.y, item.size, item.size);
        node.angle = item.angle;
        const opacity = node.addComponent(UIOpacity);
        if (quiet) {
            opacity.opacity = 0;
            tween(opacity).to(0.3, { opacity: 170 }).to(0.3, { opacity: 110 })
                .to(0.25, { opacity: 170 }).delay(0.35)
                .to(0.45, { opacity: 0 }).call(() => node.destroy()).start();
            return;
        }
        tween(opacity).to(0.30, { opacity: 155 }).to(0.30, { opacity: 255 }).union().repeat(2).start();
    }

    private note(text: string): void { this.status.string = text; }

    private dialog(title: string, body: string, actions: Array<[string, () => void]>): void {
        this.closePopup();
        const parent = this.layer(title);
        this.popup = parent;
        parent.addComponent(BlockInputEvents);
        this.panel(parent, 360, 640, WIDTH + 2, HEIGHT + 2, 0, '#332117a8', null);
        this.panel(parent, 360, 630, 560, 244 + actions.length * 70, 25, CREAM, INK, 5);
        const from = 630 - (244 + actions.length * 70) / 2;
        this.label(parent, title, 360, from + 53, 500, 58, 40, INK);
        this.label(parent, body, 360, from + 112, 514, 59, 26, INK);
        actions.forEach(([name, action], index) =>
            this.button(parent, name, 360, from + 186 + 70 * index, 428, 56, index === 0 ? SAGE : GOLD, action, 27));
    }

    private closePopup(): void {
        if (!this.popup) return;
        this.popup.active = false;
        this.popup.destroy();
        this.popup = null;
    }

    private point(x: number, y: number): Vec3 { return new Vec3(x - WIDTH / 2, HEIGHT / 2 - y); }

    private layer(name: string, parent = this.node): Node {
        const node = this.placed(parent, 360, 640, WIDTH, HEIGHT);
        node.name = name;
        return node;
    }

    private placed(parent: Node, x: number, y: number, width: number, height: number): Node {
        const node = new Node();
        node.layer = this.node.layer;
        node.setParent(parent);
        node.setPosition(this.point(x, y));
        node.addComponent(UITransform).setContentSize(width, height);
        return node;
    }

    private panel(parent: Node, x: number, y: number, w: number, h: number, radius: number, fill: string,
        stroke: string | null, weight = 4): Node {
        const node = this.placed(parent, x, y, w, h);
        const graphics = node.addComponent(Graphics);
        graphics.fillColor = this.color(fill);
        graphics.roundRect(-w / 2, -h / 2, w, h, radius);
        graphics.fill();
        if (stroke) {
            graphics.lineWidth = weight;
            graphics.strokeColor = this.color(stroke);
            graphics.stroke();
        }
        return node;
    }

    private video(parent: Node, x: number, y: number, size: number, fill: string, ink: string): void {
        const node = this.panel(parent, x, y, size, size * 0.73, 4, fill, null);
        const g = node.getComponent(Graphics)!;
        g.fillColor = this.color(ink);
        g.moveTo(-size * 0.12, -size * 0.21);
        g.lineTo(size * 0.22, 0);
        g.lineTo(-size * 0.12, size * 0.21);
        g.close();
        g.fill();
    }

    private label(parent: Node, text: string, x: number, y: number, w: number, h: number, size: number, color: string): Label {
        const node = this.placed(parent, x, y, w, h);
        const label = node.addComponent(Label);
        label.string = text;
        label.fontSize = size;
        label.lineHeight = size + 6;
        label.isBold = true;
        label.color = this.color(color);
        label.horizontalAlign = Label.HorizontalAlign.CENTER;
        label.verticalAlign = Label.VerticalAlign.CENTER;
        label.overflow = Label.Overflow.SHRINK;
        return label;
    }

    private button(parent: Node, text: string, x: number, y: number, w: number, h: number, fill: string,
        action: () => void, size: number): void {
        this.panel(parent, x, y, w, h, 15, fill, INK);
        this.label(parent, text, x, y, w - 12, h, size, INK);
        this.tapArea(parent, x, y, w, h, action);
    }

    private tapArea(parent: Node, x: number, y: number, w: number, h: number, action: () => void): void {
        this.placed(parent, x, y, w, h).on(Node.EventType.TOUCH_END, (event: EventTouch) => {
            event.propagationStopped = true;
            this.resetIdle();
            if (event.getUIStartLocation().subtract(event.getUILocation()).length() <= 26) {
                this.startMusic();
                action();
            }
        });
    }

    private image(parent: Node, frame: SpriteFrame, x: number, y: number, w: number, h: number): Node {
        const node = this.placed(parent, x, y, w, h);
        const sprite = node.addComponent(Sprite);
        sprite.sizeMode = Sprite.SizeMode.CUSTOM;
        sprite.spriteFrame = frame;
        return node;
    }

    private itemSprite(parent: Node, item: Product, x: number, y: number, size: number): Node {
        const retro = item.retro ? this.retroFrames.get(item.retro) : undefined;
        return this.image(parent, retro?.item ?? this.frames.get(item.kind)![item.variant], x, y, size, size);
    }

    private clearChildren(node: Node): void {
        for (const child of [...node.children]) {
            Tween.stopAllByTarget(child);
            const opacity = child.getComponent(UIOpacity);
            if (opacity) Tween.stopAllByTarget(opacity);
            child.active = false;
            child.destroy();
        }
    }

    private color(hex: string): Color { return new Color().fromHEX(hex); }
    private play(effect: Effect): void {
        const clip = this.sounds.get(effect);
        if (clip && !this.muted) this.audio.playOneShot(clip, 0.65);
    }

    private startMusic(): void {
        if (!this.musicEnabled || this.musicStarted || !this.music.clip) return;
        this.musicStarted = true;
        this.music.play();
    }

    private async loadMusic(): Promise<void> {
        try {
            this.music.clip = await this.loadAudio('audio/bgm/bgm1');
        } catch (error) {
            console.warn('背景音乐载入失败', error);
        }
    }

    private loadTexture(path: string): Promise<Texture2D> {
        return new Promise((resolve, reject) => resources.load(`${path}/texture`, Texture2D,
            (error, asset) => error ? reject(error) : resolve(asset)));
    }

    private loadJson<T>(path: string): Promise<T> {
        return new Promise((resolve, reject) => resources.load(path, JsonAsset,
            (error, asset) => error ? reject(error) : resolve(asset.json as unknown as T)));
    }

    private async loadRetro(): Promise<void> {
        const [texture, outline, assets] = await Promise.all([
            this.loadTexture('art/items/nostalgia'),
            this.loadTexture('art/items/nostalgia_outline'),
            this.loadJson<RetroAsset[]>('art/items/nostalgia_catalog'),
        ]);
        assets.forEach(({ id, hitRows }, index) => {
            const col = index % 6;
            const row = Math.floor(index / 6);
            this.retroFrames.set(id, {
                item: this.frame(texture, col * 256, row * 256, 256),
                outline: this.frame(outline, col * 128, row * 128, 128),
                hitRows,
            });
        });
    }

    private async loadSheet(kind: ProductKind): Promise<void> {
        const sheet = await this.loadTexture(`art/items/${kind}`);
        const frames = Array.from({ length: 6 }, (_, i) =>
            this.frame(sheet, (i % 3) * 256, Math.floor(i / 3) * 256, 256));
        this.frames.set(kind, frames);
    }

    private frame(texture: Texture2D, x: number, y: number, width: number, height = width): SpriteFrame {
        const frame = new SpriteFrame();
        frame.texture = texture;
        frame.rect = new Rect(x, y, width, height);
        frame.originalSize = new Size(width, height);
        frame.packable = false;
        return frame;
    }

    private loadAudio(path: string): Promise<AudioClip> {
        return new Promise((resolve, reject) => resources.load(path, AudioClip,
            (error, asset) => error ? reject(error) : resolve(asset)));
    }

    private async loadSound(effect: Effect): Promise<void> {
        this.sounds.set(effect, await this.loadAudio(`audio/sfx/${effect}`));
    }
}
