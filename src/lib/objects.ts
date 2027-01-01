import type { View } from './model';

export type Translate = (key: string) => ioBroker.StringOrTranslated;

export interface ObjectDef {
    id: string;
    type: 'folder' | 'channel' | 'state';
    common: Record<string, unknown>;
    /** undefined: the state has no value of Grocy, e.g. a button */
    value?: ioBroker.StateValue;
}

/** Top level folders that are created from the data of Grocy. Objects in them that Grocy no longer has are deleted. */
export const DATA_FOLDERS = ['stock', 'shoppingLists', 'chores', 'tasks', 'batteries'];

/**
 * All objects with their values for the data of Grocy.
 *
 * @param view The data
 * @param t Translates a name into all languages
 * @param low Batteries that are linked with an ioBroker state: is the battery low?
 */
export function buildObjects(view: View, t: Translate, low: ReadonlyMap<number, boolean | null>): ObjectDef[] {
    const defs: ObjectDef[] = [];
    const add = (
        id: string,
        name: string,
        type: ioBroker.CommonType,
        role: string,
        value: ioBroker.StateValue,
    ): void => {
        defs.push({ id, type: 'state', common: { name: t(name), type, role, read: true, write: false }, value });
    };
    const addList = (id: string, name: string, list: unknown[]): void => {
        add(id, name, 'string', 'json', JSON.stringify(list));
    };
    const addButton = (id: string, name: string): void => {
        defs.push({
            id,
            type: 'state',
            common: { name: t(name), type: 'boolean', role: 'button', read: false, write: true },
        });
    };
    const addInput = (id: string, name: string, desc: string): void => {
        defs.push({
            id,
            type: 'state',
            common: { name: t(name), desc: t(desc), type: 'string', role: 'text', read: true, write: true, def: '' },
        });
    };

    if (view.stock) {
        const { products, due, overdue, expired, missing } = view.stock;
        defs.push({ id: 'stock', type: 'channel', common: { name: t('Stock') } });
        add('stock.count', 'Number of products in stock', 'number', 'value', products.length);
        add('stock.dueCount', 'Number of products due soon', 'number', 'value', due.length);
        add('stock.overdueCount', 'Number of overdue products', 'number', 'value', overdue.length);
        add('stock.expiredCount', 'Number of expired products', 'number', 'value', expired.length);
        add('stock.missingCount', 'Number of missing products', 'number', 'value', missing.length);
        addList('stock.products', 'Products in stock', products);
        addList('stock.due', 'Products due soon', due);
        addList('stock.overdue', 'Overdue products', overdue);
        addList('stock.expired', 'Expired products', expired);
        addList('stock.missing', 'Products below the minimum stock', missing);
        addInput('stock.consume', 'Consume product', 'Product name, barcode or JSON');
        addInput('stock.purchase', 'Purchase product', 'Product name, barcode or JSON');
        addInput('stock.open', 'Open product', 'Product name, barcode or JSON');
    }

    if (view.shoppingLists) {
        defs.push({ id: 'shoppingLists', type: 'folder', common: { name: t('Shopping lists') } });
        for (const list of view.shoppingLists) {
            const id = `shoppingLists.${list.id}`;
            defs.push({ id, type: 'channel', common: { name: list.name } });
            add(`${id}.count`, 'Number of entries', 'number', 'value', list.items.length);
            add(
                `${id}.openCount`,
                'Number of open entries',
                'number',
                'value',
                list.items.filter(item => !item.done).length,
            );
            addList(`${id}.items`, 'Entries', list.items);
            addInput(`${id}.add`, 'Add entry', 'Product name, barcode, any text or JSON');
            addButton(`${id}.addMissing`, 'Add missing products');
            addButton(`${id}.removeDone`, 'Remove done entries');
        }
    }

    if (view.chores) {
        defs.push({ id: 'chores', type: 'folder', common: { name: t('Chores') } });
        add('chores.count', 'Number of chores', 'number', 'value', view.chores.length);
        add(
            'chores.overdueCount',
            'Number of overdue chores',
            'number',
            'value',
            view.chores.filter(chore => chore.overdue).length,
        );
        addList('chores.list', 'List of chores', view.chores);
        for (const chore of view.chores) {
            const id = `chores.${chore.id}`;
            defs.push({ id, type: 'channel', common: { name: chore.name } });
            add(`${id}.lastExecution`, 'Last execution', 'string', 'date', chore.lastExecution);
            add(`${id}.nextExecution`, 'Next execution', 'string', 'date', chore.nextExecution);
            add(`${id}.overdue`, 'Overdue', 'boolean', 'indicator', chore.overdue);
            add(`${id}.assignedTo`, 'Assigned to', 'string', 'text', chore.assignedTo);
            addButton(`${id}.execute`, 'Execute');
        }
    }

    if (view.tasks) {
        defs.push({ id: 'tasks', type: 'folder', common: { name: t('Tasks') } });
        add('tasks.count', 'Number of open tasks', 'number', 'value', view.tasks.length);
        add(
            'tasks.overdueCount',
            'Number of overdue tasks',
            'number',
            'value',
            view.tasks.filter(task => task.overdue).length,
        );
        addList('tasks.list', 'List of open tasks', view.tasks);
        for (const task of view.tasks) {
            const id = `tasks.${task.id}`;
            defs.push({ id, type: 'channel', common: { name: task.name } });
            add(`${id}.dueDate`, 'Due date', 'string', 'date', task.dueDate);
            add(`${id}.overdue`, 'Overdue', 'boolean', 'indicator', task.overdue);
            add(`${id}.category`, 'Category', 'string', 'text', task.category);
            add(`${id}.assignedTo`, 'Assigned to', 'string', 'text', task.assignedTo);
            addButton(`${id}.complete`, 'Complete');
        }
    }

    if (view.batteries) {
        defs.push({ id: 'batteries', type: 'folder', common: { name: t('Batteries') } });
        add('batteries.count', 'Number of batteries', 'number', 'value', view.batteries.length);
        add(
            'batteries.overdueCount',
            'Number of overdue batteries',
            'number',
            'value',
            view.batteries.filter(battery => battery.overdue).length,
        );
        addList('batteries.list', 'List of batteries', view.batteries);
        for (const battery of view.batteries) {
            const id = `batteries.${battery.id}`;
            defs.push({ id, type: 'channel', common: { name: battery.name } });
            add(`${id}.usedIn`, 'Used in', 'string', 'text', battery.usedIn);
            add(`${id}.lastCharge`, 'Last charge', 'string', 'date', battery.lastCharge);
            add(`${id}.nextCharge`, 'Next charge', 'string', 'date', battery.nextCharge);
            add(`${id}.overdue`, 'Overdue', 'boolean', 'indicator', battery.overdue);
            addButton(`${id}.charge`, 'Track charge cycle');
            if (low.has(battery.id)) {
                add(`${id}.low`, 'Battery low', 'boolean', 'indicator.lowbat', low.get(battery.id) ?? null);
            }
        }
    }
    return defs;
}

/**
 * Which objects may be deleted? An object with settings of the user, e.g. for the history, stays and with it
 * everything above it.
 *
 * @param obsolete IDs of the objects that no longer exist in Grocy
 * @param configured Those of them that have settings of the user
 */
export function removableIds(obsolete: string[], configured: string[]): string[] {
    return obsolete.filter(id => !configured.some(other => other === id || other.startsWith(`${id}.`)));
}
