import type { ApiStockItem, Snapshot } from './api-types';
import { cleanDate, daysLeft } from './dates';

export interface StockEntry {
    id: number;
    name: string;
    amount: number;
    unit: string;
    opened: number;
    bestBefore: string;
    daysLeft: number | null;
    location: string;
}

export interface MissingEntry {
    id: number;
    name: string;
    missing: number;
    unit: string;
    partlyInStock: boolean;
}

export interface ShoppingEntry {
    id: number;
    name: string;
    amount: number;
    unit: string;
    note: string;
    done: boolean;
}

export interface ChoreEntry {
    id: number;
    name: string;
    lastExecution: string;
    nextExecution: string;
    daysLeft: number | null;
    overdue: boolean;
    assignedTo: string;
}

export interface TaskEntry {
    id: number;
    name: string;
    dueDate: string;
    daysLeft: number | null;
    overdue: boolean;
    category: string;
    assignedTo: string;
}

export interface BatteryEntry {
    id: number;
    name: string;
    usedIn: string;
    lastCharge: string;
    nextCharge: string;
    daysLeft: number | null;
    overdue: boolean;
}

/** The data of Grocy as it is shown in ioBroker. Parts that are switched off in Grocy are null. */
export interface View {
    stock: {
        products: StockEntry[];
        due: StockEntry[];
        overdue: StockEntry[];
        expired: StockEntry[];
        missing: MissingEntry[];
    } | null;
    shoppingLists: { id: number; name: string; items: ShoppingEntry[] }[] | null;
    chores: ChoreEntry[] | null;
    tasks: TaskEntry[] | null;
    batteries: BatteryEntry[] | null;
}

/**
 * Is a feature switched on in Grocy?
 *
 * @param config Answer of `/system/config`
 * @param name Name without `FEATURE_FLAG_`
 */
export function featureEnabled(config: Record<string, unknown>, name: string): boolean {
    const value = config[`FEATURE_FLAG_${name}`];
    // settings from files and environment variables of Grocy can be texts
    return ![false, 0, 'false', '0', ''].includes(value as string);
}

/**
 * Converts the answers of Grocy.
 *
 * @param data The answers
 * @param now Time of the Grocy server as text
 */
export function buildView(data: Snapshot, now: string): View {
    const units = new Map(data.units.map(unit => [unit.id, unit]));
    const locations = new Map(data.locations.map(location => [location.id, location.name]));
    const products = new Map(data.products.map(product => [product.id, product]));

    const unitName = (id: number | null | undefined, amount: number): string => {
        const unit = id ? units.get(id) : undefined;
        return (amount === 1 ? unit?.name : unit?.name_plural || unit?.name) ?? '';
    };
    const stockEntry = (item: ApiStockItem): StockEntry => {
        // a product with sub products: Grocy shows the sum
        const sum = !!Number(item.is_aggregated_amount);
        const amount = sum ? item.amount_aggregated : item.amount;
        const bestBefore = cleanDate(item.best_before_date, true);
        return {
            id: item.product_id,
            name: item.product.name,
            amount,
            unit: unitName(item.product.qu_id_stock, amount),
            opened: sum ? item.amount_opened_aggregated : item.amount_opened,
            bestBefore,
            daysLeft: daysLeft(bestBefore, now),
            location: locations.get(item.product.location_id ?? 0) ?? '',
        };
    };
    const byDate = (
        a: { daysLeft: number | null; name: string },
        b: { daysLeft: number | null; name: string },
    ): number =>
        (a.daysLeft ?? Infinity) === (b.daysLeft ?? Infinity)
            ? a.name.localeCompare(b.name)
            : (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity);

    return {
        stock: data.stock && {
            products: data.stock.items.map(stockEntry).sort((a, b) => a.name.localeCompare(b.name)),
            due: data.stock.volatile.due_products.map(stockEntry).sort(byDate),
            overdue: data.stock.volatile.overdue_products.map(stockEntry).sort(byDate),
            expired: data.stock.volatile.expired_products.map(stockEntry).sort(byDate),
            missing: data.stock.volatile.missing_products
                .map(item => ({
                    id: item.id,
                    name: item.name,
                    missing: item.amount_missing,
                    unit: unitName(products.get(item.id)?.qu_id_stock, item.amount_missing),
                    partlyInStock: !!Number(item.is_partly_in_stock),
                }))
                .sort((a, b) => a.name.localeCompare(b.name)),
        },
        shoppingLists:
            data.shopping &&
            data.shopping.lists.map(list => ({
                id: list.id,
                name: list.name,
                items: data
                    .shopping!.items.filter(item => item.shopping_list_id === list.id)
                    .map(item => {
                        const product = item.product_id ? products.get(item.product_id) : undefined;
                        return {
                            id: item.id,
                            name: product?.name ?? item.note ?? '',
                            amount: item.amount,
                            unit: unitName(item.qu_id ?? product?.qu_id_stock, item.amount),
                            note: product ? (item.note ?? '') : '',
                            done: !!item.done,
                        };
                    }),
            })),
        chores:
            data.chores &&
            data.chores
                .map(chore => {
                    const dateOnly = !!Number(chore.track_date_only);
                    const next = cleanDate(chore.next_estimated_execution_time);
                    return {
                        id: chore.chore_id,
                        name: chore.chore_name,
                        lastExecution: cleanDate(chore.last_tracked_time, dateOnly),
                        nextExecution: cleanDate(next, dateOnly),
                        daysLeft: daysLeft(next, now),
                        overdue: !!next && next < now,
                        assignedTo: chore.next_execution_assigned_user?.display_name ?? '',
                    };
                })
                .sort(byDate),
        tasks:
            data.tasks &&
            data.tasks
                .filter(task => !task.done)
                .map(task => {
                    const dueDate = cleanDate(task.due_date, true);
                    const left = daysLeft(dueDate, now);
                    return {
                        id: task.id,
                        name: task.name,
                        dueDate,
                        daysLeft: left,
                        overdue: left !== null && left < 0,
                        category: task.category?.name ?? '',
                        assignedTo: task.assigned_to_user?.display_name ?? '',
                    };
                })
                .sort(byDate),
        batteries: data.batteries && buildBatteries(data.batteries, now).sort(byDate),
    };
}

function buildBatteries(data: NonNullable<Snapshot['batteries']>, now: string): BatteryEntry[] {
    const details = new Map(data.details.map(battery => [battery.id, battery]));
    return data.status.map(status => {
        const battery = details.get(status.battery_id);
        const next = cleanDate(status.next_estimated_charge_time);
        return {
            id: status.battery_id,
            name: battery?.name ?? `Battery ${status.battery_id}`,
            usedIn: battery?.used_in ?? '',
            lastCharge: cleanDate(status.last_tracked_time),
            nextCharge: next,
            daysLeft: daysLeft(next, now),
            overdue: !!next && next < now,
        };
    });
}
