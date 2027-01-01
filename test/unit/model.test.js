const assert = require('node:assert/strict');
const { join } = require('node:path');
const { readdirSync } = require('node:fs');
const { isLow, isMeasured, validLinks } = require('../../build/lib/battery-link');
const { cleanDate, daysLeft, ServerClock } = require('../../build/lib/dates');
const { buildView, featureEnabled } = require('../../build/lib/model');
const { buildObjects, DATA_FOLDERS, removableIds } = require('../../build/lib/objects');
const fixture = require('../fixtures/grocy.json');

const NOW = '2027-01-01 14:32:42';

function snapshot() {
    const f = structuredClone(fixture);
    return {
        stock: { items: f['/stock'], volatile: f['/stock/volatile'] },
        shopping: { lists: f['/objects/shopping_lists'], items: f['/objects/shopping_list'] },
        chores: f['/chores'],
        tasks: f['/tasks'],
        batteries: { status: f['/batteries'], details: f['/objects/batteries'] },
        products: f['/objects/products'],
        units: f['/objects/quantity_units'],
        locations: f['/objects/locations'],
    };
}

describe('dates', () => {
    it('follows the clock of the server, not the one of this computer', () => {
        const clock = new ServerClock();
        const here = Date.parse('2027-01-01T01:30:00Z');
        clock.sync('2026-12-31 23:30:00', here);
        assert.equal(clock.text(here), '2026-12-31 23:30:00');
        assert.equal(clock.text(here + 3600_000), '2027-01-01 00:30:00');
        clock.sync('nonsense', here);
        assert.equal(clock.text(here), '2026-12-31 23:30:00', 'an invalid time changes nothing');
    });

    it('cleans dates', () => {
        assert.equal(cleanDate('2999-12-31 23:59:59'), '');
        assert.equal(cleanDate(null), '');
        assert.equal(cleanDate('2027-01-04 23:59:59', true), '2027-01-04');
    });

    it('counts days', () => {
        assert.equal(daysLeft('2027-01-01', NOW), 0);
        assert.equal(daysLeft('2026-12-31', NOW), -1);
        assert.equal(daysLeft('2027-03-29 01:00:00', '2027-03-27 23:00:00'), 2, 'also when the clocks change');
        assert.equal(daysLeft('', NOW), null);
    });
});

describe('battery link', () => {
    it('percent: low and full have a distance', () => {
        assert.equal(isLow(20, null), true);
        assert.equal(isLow(50, true), true);
        assert.equal(isLow(50, false), false);
        assert.equal(isLow(50, null), false);
        assert.equal(isLow(80, true), false);
    });
    it('indicator', () => {
        assert.equal(isLow(true, null), true);
        assert.equal(isLow(false, true), false);
    });
    it('ignores values without a meaning', () => {
        for (const value of [null, undefined, '', 'low', NaN]) {
            assert.equal(isLow(value, true), null);
        }
    });
    it('a mere request is no measured value', () => {
        assert.equal(isMeasured('hm-rpc.0.A.LOWBAT', { ack: true, from: 'system.adapter.hm-rpc.0' }), true);
        assert.equal(isMeasured('hm-rpc.0.A.LOWBAT', { ack: false, from: 'system.adapter.admin.0' }), false);
        assert.equal(isMeasured('hm-rpc.0.A.LOWBAT', { ack: false, from: 'system.adapter.hm-rpc.1' }), false);
        assert.equal(isMeasured('hm-rpc.0.A.LOWBAT', { ack: false }), false);
        assert.equal(isMeasured('cloud.0.services.x', { ack: false, from: 'system.adapter.cloud.0' }), true);
        assert.equal(isMeasured('0_userdata.0.battery', { ack: false, from: 'system.adapter.admin.0' }), true);
        assert.equal(isMeasured('javascript.0.battery', { ack: false, from: 'system.adapter.admin.0' }), true);
    });
    it('uses only complete links', () => {
        assert.deepEqual(
            validLinks([
                { enabled: true, batteryId: '3', stateId: 'a.0.b' },
                { batteryId: 4, stateId: 'a.0.c' },
                { enabled: false, batteryId: 5, stateId: 'a.0.d' },
                { enabled: true, batteryId: '', stateId: 'a.0.e' },
                { enabled: true, batteryId: '6', stateId: '' },
                null,
            ]),
            [
                { batteryId: 3, stateId: 'a.0.b' },
                { batteryId: 4, stateId: 'a.0.c' },
            ],
        );
        assert.deepEqual(validLinks(undefined), []);
    });
});

describe('removableIds', () => {
    it('keeps objects with settings of the user and everything above them', () => {
        const ids = ['tasks.1', 'tasks.1.dueDate', 'tasks.1.complete', 'tasks.10', 'tasks.10.dueDate'];
        assert.deepEqual(removableIds(ids, ['tasks.1.dueDate']), ['tasks.1.complete', 'tasks.10', 'tasks.10.dueDate']);
        assert.deepEqual(removableIds(ids, ['tasks.10']), ['tasks.1', 'tasks.1.dueDate', 'tasks.1.complete', 'tasks.10.dueDate']);
        assert.deepEqual(removableIds(ids, []), ids);
    });
});

describe('buildView', () => {
    const view = buildView(snapshot(), NOW);

    it('stock with unit, location and days', () => {
        const eggs = view.stock.products.find(item => item.name === 'Eggs');
        assert.deepEqual(eggs, {
            id: 5,
            name: 'Eggs',
            amount: eggs.amount,
            unit: 'Pieces',
            opened: 0,
            bestBefore: '2027-01-02',
            daysLeft: 1,
            location: 'Fridge',
        });
        assert.deepEqual(
            view.stock.missing.map(item => [item.name, item.missing, item.unit, item.partlyInStock]),
            [
                ['Crisps', 5, 'Packs', view.stock.missing[0].partlyInStock],
                ['Gummy bears', 4, 'Packs', true],
            ],
        );
        assert.ok(view.stock.overdue.every(item => item.daysLeft < 0));
    });

    it('shows the sum of the sub products', () => {
        const data = snapshot();
        Object.assign(data.stock.items[0], { is_aggregated_amount: 1, amount: 0, amount_aggregated: 7 });
        const name = data.stock.items[0].product.name;
        assert.equal(buildView(data, NOW).stock.products.find(item => item.name === name).amount, 7);
    });

    it('shopping list with products and free texts', () => {
        const [list] = view.shoppingLists;
        assert.equal(list.items.length, 5);
        assert.deepEqual(list.items[0], {
            id: 1,
            name: 'Some good snacks',
            amount: 1,
            unit: '',
            note: '',
            done: false,
        });
        assert.equal(list.items[1].name, 'Minced meat');
        assert.equal(list.items[1].unit, 'Pack');
    });

    it('chores: overdue by the time of the server, the next ones first', () => {
        assert.deepEqual(
            view.chores.filter(chore => chore.overdue).map(chore => chore.name),
            ['Mop the kitchen floor'],
        );
        assert.equal(view.chores[0].nextExecution, '2026-12-28');
        const later = buildView(snapshot(), '2027-01-02 00:00:00');
        assert.equal(later.chores.filter(chore => chore.overdue).length, 3);
    });

    it('tasks: due today is not overdue, done tasks are left out', () => {
        assert.deepEqual(
            view.tasks.map(task => [task.name, task.overdue]),
            [
                ['Task2', true],
                ['Task3', false],
                ['Task4', false],
                ['Task5', false],
                ['Task1', false],
            ],
        );
        const data = snapshot();
        data.tasks[0].done = 1;
        assert.equal(buildView(data, NOW).tasks.length, 4);
    });

    it('batteries: without an interval there is no next charge', () => {
        const battery = view.batteries.find(item => item.name === 'Battery2');
        assert.equal(battery.nextCharge, '');
        assert.equal(battery.overdue, false);
        assert.equal(view.batteries.find(item => item.name === 'Battery3').overdue, true);
    });
});

describe('buildObjects', () => {
    const t = key => ({ en: key });

    it('creates valid objects', () => {
        const defs = buildObjects(buildView(snapshot(), NOW), t, new Map([[1, true]]));
        const ids = defs.map(def => def.id);
        assert.equal(new Set(ids).size, ids.length, 'no ID twice');
        for (const def of defs) {
            assert.ok(DATA_FOLDERS.includes(def.id.split('.')[0]), def.id);
            const parent = def.id.split('.').slice(0, -1).join('.');
            assert.ok(!parent || ids.indexOf(parent) < ids.indexOf(def.id), `${def.id} has a parent`);
            if (def.type === 'state' && def.value !== undefined && def.value !== null) {
                assert.equal(typeof def.value, def.common.type, def.id);
            }
        }
        assert.equal(defs.find(def => def.id === 'batteries.1.low').value, true);
        assert.ok(!ids.includes('batteries.2.low'), 'only linked batteries have the state');
    });

    it('creates nothing for the parts that are switched off in Grocy', () => {
        const view = { stock: null, shoppingLists: null, chores: null, tasks: null, batteries: null };
        assert.deepEqual(buildObjects(view, t, new Map()), []);
        assert.equal(featureEnabled({ FEATURE_FLAG_TASKS: false }, 'TASKS'), false);
        assert.equal(featureEnabled({ FEATURE_FLAG_TASKS: '0' }, 'TASKS'), false);
        assert.equal(featureEnabled({ FEATURE_FLAG_TASKS: true }, 'TASKS'), true);
        assert.equal(featureEnabled({}, 'TASKS'), true);
    });

    it('all names are translated', () => {
        const used = new Set();
        buildObjects(buildView(snapshot(), NOW), key => used.add(key) && key, new Map([[1, true]]));
        const collect = value => {
            for (const [key, item] of Object.entries(value)) {
                if (item && typeof item === 'object') {
                    collect(item);
                } else if (['label', 'help', 'text', 'title'].includes(key)) {
                    used.add(item);
                }
            }
        };
        collect(require('../../admin/jsonConfig.json'));
        const dir = join(__dirname, '../../admin/i18n');
        const files = readdirSync(dir);
        assert.equal(files.length, 11);
        for (const file of files) {
            const words = require(join(dir, file));
            assert.deepEqual([...used].filter(key => !words[key]), [], file);
        }
    });
});
