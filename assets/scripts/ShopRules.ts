export type ProductKind = 'chips' | 'soda_can' | 'candy' | 'toy_car' | 'spiral_notebook' | 'ice_pop' | 'soap';
export type Category = 'snack' | 'drink' | 'candy' | 'stationery' | 'toy' | 'frozen' | 'other';

export interface Product {
    id: string;
    kind: ProductKind;
    category: Category;
    variant: number;
    retro?: string;
    x: number;
    y: number;
    size: number;
    angle: number;
    blockedBy: string[];
}

export interface Goal {
    category: Category;
    title: string;
    need: number;
}

export interface BoxPlan extends Goal {
    locked?: boolean;
    early?: boolean;
    next?: Goal[];
}

interface BoxState {
    readonly goals: Goal[];
    locked: boolean;
    stage: number;
    count: number;
}

export interface Level {
    title: string;
    freeSlots: number;
    extraSlots: number;
    tutorial?: string;
    goals: BoxPlan[];
    items: Product[];
    guide: string[];
}

export type Move =
    | { type: 'blocked'; blocker: string }
    | { type: 'tray'; slot: number }
    | { type: 'box'; index: number }
    | { type: 'full' | 'invalid' };

export type Outcome = 'playing' | 'cleared' | 'failed';

interface BoxPickup {
    id: string;
    index: number;
}

export class ShopRules {
    readonly scene: Set<string>;
    readonly tray: string[] = [];
    readonly boxes: BoxState[];
    private readonly items: Map<string, Product>;
    private extra = 0;
    private fulfilled = 0;

    constructor(readonly level: Level) {
        this.items = new Map(level.items.map(item => [item.id, item]));
        this.scene = new Set(this.items.keys());
        this.boxes = level.goals.map(plan => ({
            goals: [plan, ...(plan.next ?? [])],
            locked: !!plan.locked,
            stage: 0,
            count: 0,
        }));
    }

    get capacity(): number { return this.level.freeSlots + this.extra; }
    get trayFull(): boolean { return this.tray.length >= this.capacity; }
    get canExpand(): boolean { return !this.trayFull && this.extra < this.level.extraSlots; }
    get completedGoals(): number { return this.fulfilled; }

    activeGoal(index: number): Goal | undefined {
        const box = this.boxes[index];
        return box.locked ? undefined : box.goals[box.stage];
    }

    blocker(id: string): string | undefined {
        return this.items.get(id)?.blockedBy.find(blocker => this.scene.has(blocker));
    }

    accepts(category: Category): boolean {
        return this.targetBox(category) >= 0;
    }

    move(id: string): Move {
        const item = this.items.get(id);
        if (!item || !this.scene.has(id)) return { type: 'invalid' };
        if (this.trayFull) return { type: 'full' };
        const blocker = this.blocker(id);
        if (blocker) return { type: 'blocked', blocker };
        const index = this.targetBox(item.category);
        if (index >= 0) {
            this.collect(id, index);
            return { type: 'box', index };
        }
        this.scene.delete(id);
        this.tray.push(id);
        return { type: 'tray', slot: this.tray.length - 1 };
    }

    canAbsorb(): boolean {
        return !this.trayFull && this.level.items.some(item =>
            this.scene.has(item.id) && this.accepts(item.category));
    }

    absorb(): BoxPickup[] {
        if (this.trayFull) return [];
        const pickups: BoxPickup[] = [];
        const selected = new Set<string>();
        // Choose against the current goals before any of the boxes advances.
        for (let index = 0; index < this.boxes.length; index++) {
            const goal = this.activeGoal(index);
            if (!goal) continue;
            const item = this.level.items.find(product =>
                product.category === goal.category && this.scene.has(product.id) && !selected.has(product.id));
            if (!item) continue;
            selected.add(item.id);
            pickups.push({ id: item.id, index });
        }
        for (const { id, index } of pickups) this.collect(id, index);
        return pickups;
    }

    expand(): void {
        if (this.canExpand) this.extra += 1;
    }

    unlock(index: number): number {
        const box = this.boxes[index];
        if (!this.canUnlock(index)) return 0;
        const before = this.tray.length;
        if (this.level.goals[index].early) {
            const category = box.goals[0].category;
            const source = this.earlySource(category);
            if (!source) return 0;
            const stage = source.goals.findIndex((goal, i) => i >= source.stage && goal.category === category);
            source.goals.splice(stage, 1);
            if (stage === source.stage) {
                box.count = source.count;
                source.count = 0;
                this.recover(this.boxes.indexOf(source));
            }
        }
        box.locked = false;
        this.recover(index);
        return before - this.tray.length;
    }

    canUnlock(index: number): boolean {
        const box = this.boxes[index];
        return !this.trayFull && !!box?.locked &&
            (!this.level.goals[index].early || !!this.earlySource(box.goals[0].category));
    }

    outcome(): Outcome {
        if (this.trayFull) return 'failed';
        const complete = this.boxes.every((_, index) => !this.activeGoal(index));
        if (complete) return this.scene.size === 0 && this.tray.length === 0 ? 'cleared' : 'failed';
        return 'playing';
    }

    hint(): string | undefined {
        if (this.trayFull) return undefined;
        const target = this.directHint();
        if (target) return target;
        return this.level.guide.find(id => this.scene.has(id) && !this.blocker(id));
    }

    directHint(): string | undefined {
        if (this.trayFull) return undefined;
        return this.level.items.find(item =>
            this.scene.has(item.id) && this.accepts(item.category) && !this.blocker(item.id))?.id;
    }

    private targetBox(category: Category): number {
        return this.boxes.findIndex((_, index) => this.activeGoal(index)?.category === category);
    }

    private earlySource(category: Category): BoxState | undefined {
        return this.boxes.find(candidate => !candidate.locked &&
            candidate.goals.slice(candidate.stage).some(goal => goal.category === category));
    }

    private collect(id: string, index: number): void {
        this.scene.delete(id);
        if (this.addToBox(index)) this.recover(index);
    }

    private addToBox(index: number): boolean {
        const box = this.boxes[index];
        const goal = box.goals[box.stage];
        box.count += 1;
        if (box.count < goal.need) return false;
        box.stage += 1;
        box.count = 0;
        this.fulfilled += 1;
        return true;
    }

    private recover(index: number): number {
        const previousTraySize = this.tray.length;
        let goal = this.activeGoal(index);
        while (goal) {
            const slot = this.tray.findIndex(id => this.items.get(id)?.category === goal?.category);
            if (slot < 0) break;
            this.tray.splice(slot, 1);
            this.addToBox(index);
            goal = this.activeGoal(index);
        }
        return previousTraySize - this.tray.length;
    }
}
