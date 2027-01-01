const assert = require('node:assert/strict');
const { Actions, parseInput, purchaseAmount } = require('../../build/lib/actions');
const { GrocyClient } = require('../../build/lib/client');
const { FakeGrocy, KEY } = require('../lib/fake-grocy');

describe('parseInput', () => {
    it('text or JSON', () => {
        assert.deepEqual(parseInput(' Milk '), { text: 'Milk' });
        assert.deepEqual(parseInput(4006381333931), { text: '4006381333931' });
        assert.deepEqual(parseInput('{"product":"Milk","amount":2}'), { product: 'Milk', amount: 2 });
        assert.throws(() => parseInput('{"product":'), /Invalid JSON/);
    });
});

describe('purchaseAmount', () => {
    const details = (barcode, factor = 10) => ({
        product: { name: 'Eggs', qu_id_stock: 2, qu_id_purchase: 3 },
        product_barcodes: barcode ? [{ barcode: '123', ...barcode }] : [],
        qu_conversion_factor_purchase_to_stock: factor,
    });
    it('one purchase unit in stock units', () => assert.equal(purchaseAmount(details()), 10));
    it('content of the package', () => {
        assert.equal(purchaseAmount(details({ amount: 6, qu_id: 2 }), '123'), 6);
        assert.equal(purchaseAmount(details({ amount: 2, qu_id: 3 }), '123'), 20);
        assert.equal(purchaseAmount(details({ amount: null, qu_id: null }), '123'), 10);
    });
    it('refuses to guess', () => {
        assert.throws(() => purchaseAmount(details({ amount: 1, qu_id: 9 }), '123'), /specify an amount/);
        assert.throws(() => purchaseAmount(details(undefined, null)), /specify an amount/);
    });
});

describe('Actions', () => {
    let grocy;
    let actions;

    beforeEach(async () => {
        grocy = await new FakeGrocy().listen();
        const data = grocy.data;
        actions = new Actions(new GrocyClient({ url: grocy.url, apiKey: KEY }), () => ({
            products: data['/objects/products'],
            shopping: { lists: data['/objects/shopping_lists'], items: data['/objects/shopping_list'] },
            chores: data['/chores'],
            tasks: data['/tasks'],
            batteries: { status: data['/batteries'], details: data['/objects/batteries'] },
        }));
    });
    afterEach(() => grocy.close());

    const ok = async (command, input, result, path, body) => {
        assert.deepEqual(await actions.run(command, input), result);
        assert.deepEqual(grocy.posts(), [[path, body]]);
    };
    const refused = async (command, input, message) => {
        await assert.rejects(actions.run(command, input), { message });
        assert.deepEqual(grocy.posts(), [], 'nothing is booked');
    };
    const consumed = (amount, spoiled = false) => ({ amount, spoiled, transaction_type: 'consume' });

    it('consumes by name, in any case', () =>
        ok(
            'consume',
            { text: 'cookies' },
            { product: 'Cookies', amount: 1, spoiled: false },
            '/stock/products/1/consume',
            consumed(1),
        ));
    it('consumes by barcode', () =>
        ok(
            'consume',
            { text: '22111968' },
            { product: 'Gulash soup', amount: 1, spoiled: false },
            '/stock/products/8/consume',
            consumed(1),
        ));
    it('consumes by ID with all fields', () =>
        ok(
            'consume',
            { product: 1, amount: 2.5, spoiled: true },
            { product: 'Cookies', amount: 2.5, spoiled: true },
            '/stock/products/1/consume',
            consumed(2.5, true),
        ));
    it('opens', () =>
        ok('open', { text: 'Cookies' }, { product: 'Cookies', amount: 1 }, '/stock/products/1/open', { amount: 1 }));
    it('purchases a purchase unit, Grocy sets the date', () =>
        ok(
            'purchase',
            { text: 'Eggs' },
            { product: 'Eggs', amount: 10, bestBefore: '2027-02-01' },
            '/stock/products/5/add',
            { amount: 10, transaction_type: 'purchase' },
        ));
    it('purchases with date and price', () =>
        ok(
            'purchase',
            { product: 'Eggs', amount: 6, bestBefore: 'never', price: 0.3 },
            { product: 'Eggs', amount: 6, bestBefore: 'never' },
            '/stock/products/5/add',
            { amount: 6, transaction_type: 'purchase', best_before_date: '2999-12-31', price: 0.3 },
        ));

    it('a number as text is a barcode and never an ID', () =>
        refused('consume', { text: '1' }, 'No product with barcode 1 found'));
    it('unknown product', () => refused('consume', { product: 'Caviar' }, 'There is no product "Caviar" in Grocy'));
    it('unknown text', () => refused('consume', { text: 'Caviar' }, 'No product with barcode Caviar found'));
    it('no product', () => refused('consume', { amount: 1 }, 'No product specified'));
    it('product and barcode', () =>
        refused('consume', { product: 1, barcode: '1' }, 'Specify either a product or a barcode'));
    for (const amount of [0, -1, 'x', '', null, NaN, true]) {
        it(`amount ${JSON.stringify(amount)}`, () => refused('consume', { product: 1, amount }, /^Invalid amount/));
    }
    it('typing error in a field', () =>
        refused('purchase', { product: 1, best_before: '2027-05-01' }, /^Unknown field "best_before"/));
    for (const bestBefore of ['01.05.2027', '2027-02-30', '', 5]) {
        it(`date ${bestBefore}`, () => refused('purchase', { product: 1, bestBefore }, /^Invalid date/));
    }
    it('price', () => refused('purchase', { product: 1, price: 'cheap' }, 'Invalid price: cheap'));
    it('spoiled as text', () => refused('consume', { product: 1, spoiled: 'false' }, /must be true or false/));
    it('a product weighed with its container needs an amount', async () => {
        grocy.data['/objects/products'].find(product => product.id === 1).enable_tare_weight_handling = 1;
        await refused('consume', { product: 1 }, /specify an amount/);
    });
    it('more than in stock: the text of Grocy', () =>
        assert.rejects(actions.run('consume', { product: 1, amount: 9999 }), /cannot be > current stock amount/));

    it('shopping list: product', () =>
        ok(
            'addToShoppingList',
            { list: 1, text: 'milk' },
            { list: 1, product: 'Milk', amount: 1 },
            '/stock/shoppinglist/add-product',
            { product_id: 23, list_id: 1, product_amount: 1 },
        ));
    it('shopping list: free text', () =>
        ok(
            'addToShoppingList',
            { list: 1, text: 'Flowers for Anna' },
            { list: 1, note: 'Flowers for Anna', amount: 1 },
            '/objects/shopping_list',
            { shopping_list_id: 1, note: 'Flowers for Anna', amount: 1 },
        ));
    it('shopping list: an unknown barcode is not a text', () =>
        refused('addToShoppingList', { text: '4006381333931' }, 'No product with barcode 4006381333931 found'));
    it('shopping list: an unknown product is not a text', () =>
        refused('addToShoppingList', { product: 'Caviar' }, 'There is no product "Caviar" in Grocy'));
    it('shopping list: nothing', () => refused('addToShoppingList', {}, /^Nothing to add/));
    it('shopping list: unknown list', () =>
        refused('addToShoppingList', { list: 7, text: 'Milk' }, 'There is no shopping list "7" in Grocy'));
    it('shopping list: remove', () =>
        ok(
            'removeFromShoppingList',
            { product: 'Crisps', amount: 5 },
            { list: 1, product: 'Crisps', amount: 5 },
            '/stock/shoppinglist/remove-product',
            { product_id: 4, list_id: 1, product_amount: 5 },
        ));
    it('shopping list: missing products', () =>
        ok('addMissingProducts', {}, { list: 1 }, '/stock/shoppinglist/add-missing-products', { list_id: 1 }));
    it('shopping list: remove only done entries', () =>
        ok('removeDoneEntries', { list: 'Shopping list' }, { list: 1 }, '/stock/shoppinglist/clear', {
            list_id: 1,
            done_only: true,
        }));

    it('chore by name', () =>
        ok(
            'executeChore',
            { chore: 'Take out the trash' },
            { chore: 'Take out the trash', skipped: false },
            '/chores/3/execute',
            { skipped: false },
        ));
    it('task by ID', () => ok('completeTask', { task: 2 }, { task: 'Task2' }, '/tasks/2/complete', {}));
    it('battery', () =>
        ok('chargeBattery', { battery: '3' }, { battery: 'Battery3' }, '/batteries/3/charge', {}));
    it('unknown task', () => refused('completeTask', { task: 99 }, 'There is no task "99" in Grocy'));
    it('no chore', () => refused('executeChore', {}, 'No chore specified'));
    it('unknown command', () => refused('toString', {}, 'Unknown command "toString"'));
});
