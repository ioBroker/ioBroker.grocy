import type { ApiBarcode, ApiProduct, ApiProductDetails, Snapshot } from './api-types';
import type { GrocyClient } from './client';

export type Input = Record<string, unknown>;
export type Result = Record<string, string | number | boolean>;

const NEVER = '2999-12-31';

/** The fields every command accepts. Others are refused: a typing error must not become a wrong booking. */
const FIELDS: Record<string, readonly string[]> = {
    consume: ['text', 'product', 'barcode', 'amount', 'spoiled'],
    purchase: ['text', 'product', 'barcode', 'amount', 'bestBefore', 'price'],
    open: ['text', 'product', 'barcode', 'amount'],
    addToShoppingList: ['text', 'product', 'barcode', 'amount', 'note', 'list'],
    removeFromShoppingList: ['text', 'product', 'barcode', 'amount', 'list'],
    addMissingProducts: ['list'],
    removeDoneEntries: ['list'],
    executeChore: ['chore', 'skipped'],
    completeTask: ['task'],
    chargeBattery: ['battery'],
};

export function isCommand(command: string): boolean {
    return Object.prototype.hasOwnProperty.call(FIELDS, command);
}

/**
 * The value of a command state: JSON with the fields of the command, everything else is a text.
 *
 * @param value Value of the state
 */
export function parseInput(value: unknown): Input {
    const plain = value === undefined || value === null ? '' : text(value).trim();
    if (!plain.startsWith('{')) {
        return { text: plain };
    }
    try {
        return JSON.parse(plain) as Input;
    } catch (e) {
        throw new Error(`Invalid JSON: ${(e as Error).message}`);
    }
}

/**
 * Finds an entry by its ID (number) or its name.
 *
 * @param list Entries of Grocy
 * @param ref ID or name
 */
export function findEntry<T extends { id: number; name: string }>(list: readonly T[], ref: unknown): T | undefined {
    if (typeof ref === 'number') {
        return list.find(entry => entry.id === ref);
    }
    if (typeof ref !== 'string' || !ref.trim()) {
        return undefined;
    }
    const name = ref.trim().toLowerCase();
    return (
        list.find(entry => entry.name.trim().toLowerCase() === name) ??
        (/^\d+$/.test(name) ? list.find(entry => entry.id === Number(name)) : undefined)
    );
}

/**
 * The amount in stock units that one purchase means, as on the purchase page of Grocy: the content of the package if
 * the barcode has one, otherwise one purchase unit.
 *
 * @param details Product
 * @param barcode The scanned barcode
 */
export function purchaseAmount(details: ApiProductDetails, barcode?: string): number {
    const { product } = details;
    const factor =
        product.qu_id_purchase === product.qu_id_stock ? 1 : details.qu_conversion_factor_purchase_to_stock || null;
    const entry: ApiBarcode | undefined = barcode
        ? details.product_barcodes?.find(item => item.barcode.toLowerCase() === barcode.toLowerCase())
        : undefined;
    const count = entry?.amount || 1;
    const unit = entry?.qu_id ?? product.qu_id_purchase;
    if (unit === product.qu_id_stock) {
        return count;
    }
    if (unit === product.qu_id_purchase && factor) {
        return count * factor;
    }
    throw new Error(`Cannot convert the purchase unit of "${product.name}" into its stock unit, specify an amount`);
}

/** Carries out the commands of states and messages. */
export class Actions {
    private readonly client: GrocyClient;
    private readonly data: () => Snapshot | null;

    /**
     * @param client API of Grocy
     * @param data The last data read from Grocy
     */
    public constructor(client: GrocyClient, data: () => Snapshot | null) {
        this.client = client;
        this.data = data;
    }

    /**
     * @param command Name of the command
     * @param input Its fields
     * @returns What was booked
     */
    public async run(command: string, input: Input): Promise<Result> {
        if (!isCommand(command)) {
            throw new Error(`Unknown command "${command}"`);
        }
        if (!input || typeof input !== 'object' || Array.isArray(input)) {
            throw new Error('The parameters must be an object');
        }
        const unknown = Object.keys(input).filter(key => !FIELDS[command].includes(key));
        if (unknown.length) {
            throw new Error(`Unknown field "${unknown[0]}". Possible: ${FIELDS[command].join(', ')}`);
        }
        switch (command) {
            case 'consume':
            case 'open':
                return this.takeOut(command, input);
            case 'purchase':
                return this.purchase(input);
            case 'addToShoppingList':
                return this.addToShoppingList(input);
            case 'removeFromShoppingList':
                return this.removeFromShoppingList(input);
            case 'addMissingProducts': {
                const list = this.list(input);
                await this.client.post('/stock/shoppinglist/add-missing-products', { list_id: list });
                return { list };
            }
            case 'removeDoneEntries': {
                const list = this.list(input);
                await this.client.post('/stock/shoppinglist/clear', { list_id: list, done_only: true });
                return { list };
            }
            case 'executeChore': {
                const chores = (this.data()?.chores ?? []).map(c => ({ id: c.chore_id, name: c.chore_name }));
                const chore = required(findEntry(chores, input.chore), 'chore', input.chore);
                const skipped = flag(input.skipped, 'skipped');
                await this.client.post(`/chores/${chore.id}/execute`, { skipped });
                return { chore: chore.name, skipped };
            }
            case 'completeTask': {
                const task = required(findEntry(this.data()?.tasks ?? [], input.task), 'task', input.task);
                await this.client.post(`/tasks/${task.id}/complete`);
                return { task: task.name };
            }
            default: {
                const batteries = this.data()?.batteries?.details ?? [];
                const battery = required(findEntry(batteries, input.battery), 'battery', input.battery);
                await this.client.post(`/batteries/${battery.id}/charge`);
                return { battery: battery.name };
            }
        }
    }

    private async takeOut(command: 'consume' | 'open', input: Input): Promise<Result> {
        const { details } = await this.product(input);
        const { product } = details;
        if (input.amount === undefined && product.enable_tare_weight_handling) {
            throw new Error(`"${product.name}" is weighed with its container, specify an amount`);
        }
        const quick = command === 'open' ? product.quick_open_amount : product.quick_consume_amount;
        const amount = positive(input.amount, quick || 1);
        const spoiled = flag(input.spoiled, 'spoiled');
        await this.client.post(
            `/stock/products/${product.id}/${command}`,
            command === 'open' ? { amount } : { amount, spoiled, transaction_type: 'consume' },
        );
        return { product: product.name, amount, ...(command === 'consume' ? { spoiled } : {}) };
    }

    private async purchase(input: Input): Promise<Result> {
        const { details, barcode } = await this.product(input);
        const { product } = details;
        if (input.amount === undefined && product.enable_tare_weight_handling) {
            throw new Error(`"${product.name}" is weighed with its container, specify an amount`);
        }
        const amount = input.amount === undefined ? purchaseAmount(details, barcode) : positive(input.amount);
        const body: Input = { amount, transaction_type: 'purchase' };
        if (input.bestBefore !== undefined) {
            body.best_before_date = bestBefore(input.bestBefore);
        }
        if (input.price !== undefined) {
            const price = Number(input.price);
            if (!Number.isFinite(price) || price < 0 || input.price === '') {
                throw new Error(`Invalid price: ${text(input.price)}`);
            }
            body.price = price;
        }
        const log = await this.client.post<{ best_before_date?: string }[]>(`/stock/products/${product.id}/add`, body);
        // without a date Grocy uses the default of the product
        const date = Array.isArray(log) ? log[0]?.best_before_date : undefined;
        return { product: product.name, amount, ...(date ? { bestBefore: date === NEVER ? 'never' : date } : {}) };
    }

    private async addToShoppingList(input: Input): Promise<Result> {
        const list = this.list(input);
        const amount = positive(input.amount, 1);
        const note = input.note === undefined ? '' : text(input.note).trim();
        const plain = input.text === undefined ? '' : text(input.text).trim();
        const isBarcode = /^\d{6,}$/.test(plain) || /^grcy:/i.test(plain);
        const known = plain && !isBarcode ? this.byName(plain) : undefined;
        if (input.product === undefined && input.barcode === undefined && !known && !isBarcode) {
            // neither product nor barcode: an entry with this text
            const entry = [plain, note].filter(part => part).join(', ');
            if (!entry) {
                throw new Error('Nothing to add: specify a product, a barcode or a text');
            }
            await this.client.post('/objects/shopping_list', { shopping_list_id: list, note: entry, amount });
            return { list, note: entry, amount };
        }
        const { product } = (await this.product(input)).details;
        await this.client.post('/stock/shoppinglist/add-product', {
            product_id: product.id,
            list_id: list,
            product_amount: amount,
            ...(note ? { note } : {}),
        });
        return { list, product: product.name, amount };
    }

    private async removeFromShoppingList(input: Input): Promise<Result> {
        const list = this.list(input);
        const amount = positive(input.amount, 1);
        const { product } = (await this.product(input)).details;
        await this.client.post('/stock/shoppinglist/remove-product', {
            product_id: product.id,
            list_id: list,
            product_amount: amount,
        });
        return { list, product: product.name, amount };
    }

    private byName(name: unknown): ApiProduct | undefined {
        return findEntry(
            (this.data()?.products ?? []).filter(product => product.active !== 0),
            name,
        );
    }

    /** Reads the product that is meant by `product` (ID or name), `barcode` or `text` (name or barcode). */
    private async product(input: Input): Promise<{ details: ApiProductDetails; barcode?: string }> {
        const given = ['product', 'barcode', 'text'].filter(key => input[key] !== undefined && input[key] !== '');
        if (given.length !== 1) {
            throw new Error(given.length ? 'Specify either a product or a barcode' : 'No product specified');
        }
        let barcode = input.barcode === undefined ? '' : text(input.barcode).trim();
        if (!barcode) {
            const ref = input.product ?? input.text;
            // a text with digits only is a barcode and never the ID of a product
            const isNumber = input.product === undefined && /^\d+$/.test(text(ref).trim());
            const product = isNumber ? undefined : this.byName(ref);
            if (product) {
                return { details: await this.client.get<ApiProductDetails>(`/stock/products/${product.id}`) };
            }
            if (input.product !== undefined) {
                throw new Error(`There is no product "${text(ref)}" in Grocy`);
            }
            barcode = text(ref).trim();
        }
        const path = `/stock/products/by-barcode/${encodeURIComponent(barcode)}`;
        return { details: await this.client.get<ApiProductDetails>(path), barcode };
    }

    private list(input: Input): number {
        const lists = this.data()?.shopping?.lists ?? [];
        // 1 is the default list of Grocy, it cannot be deleted
        return required(findEntry(lists, input.list ?? 1), 'shopping list', input.list ?? 1).id;
    }
}

function text(value: unknown): string {
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : JSON.stringify(value);
}

function required<T>(entry: T | undefined, what: string, ref: unknown): T {
    if (!entry) {
        throw new Error(
            ref === undefined || ref === '' ? `No ${what} specified` : `There is no ${what} "${text(ref)}" in Grocy`,
        );
    }
    return entry;
}

function positive(value: unknown, def?: number): number {
    if (value === undefined && def !== undefined) {
        return def;
    }
    const amount = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
    if (!Number.isFinite(amount) || amount <= 0) {
        throw new Error(`Invalid amount: ${text(value)}`);
    }
    return amount;
}

function flag(value: unknown, name: string): boolean {
    if (value === undefined) {
        return false;
    }
    if (typeof value !== 'boolean') {
        throw new Error(`"${name}" must be true or false`);
    }
    return value;
}

function bestBefore(value: unknown): string {
    if (value === 'never') {
        return NEVER;
    }
    const date = text(value);
    // the second check refuses days that do not exist, e.g. 2027-02-30
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null;
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
        throw new Error(`Invalid date: ${date}. Use YYYY-MM-DD or "never"`);
    }
    return date;
}
