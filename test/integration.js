const assert = require('node:assert/strict');
const path = require('node:path');
const { tests } = require('@iobroker/testing');
const { FakeGrocy, KEY } = require('./lib/fake-grocy');

// Runs the adapter in a temporary js-controller against the recorded answers of Grocy. With GROCY_URL and GROCY_KEY it
// runs against a real Grocy with demo data. Attention: the test books products, chores, tasks and batteries there!
const real = process.env.GROCY_URL ? { url: process.env.GROCY_URL, apiKey: process.env.GROCY_KEY } : null;
const LINKED = 'test.0.battery';

tests.integration(path.join(__dirname, '..'), {
    defineAdditionalTests({ suite }) {
        suite(`With ${real ? 'a real' : 'the recorded'} Grocy`, getHarness => {
            let harness;
            let fake;

            const getState = async id => (await harness.states.getStateAsync(id))?.val;
            const getObject = id => harness.objects.getObjectAsync(id);
            const waitFor = async (what, check) => {
                const end = Date.now() + 20_000;
                for (;;) {
                    const result = await check();
                    if (result) {
                        return result;
                    }
                    assert.ok(Date.now() < end, `timeout: ${what}`);
                    await new Promise(resolve => setTimeout(resolve, 50));
                }
            };
            const command = async (id, val) => {
                await harness.states.setStateAsync('grocy.0.info.lastCommand', { val: '', ack: true });
                await harness.states.setStateAsync(`grocy.0.${id}`, { val, ack: false });
                const result = await waitFor(`result of ${id}`, () => getState('grocy.0.info.lastCommand'));
                return JSON.parse(result);
            };
            const send = (name, message) =>
                new Promise(resolve => harness.sendTo('grocy.0', name, message, answer => resolve(answer)));

            before(async function () {
                this.timeout(60_000);
                harness = getHarness();
                fake = real ? null : await new FakeGrocy().listen();
                await harness.objects.setObjectAsync(LINKED, {
                    type: 'state',
                    common: { name: 'x', type: 'number', role: 'value.battery', read: true, write: false },
                    native: {},
                });
                await harness.states.setStateAsync(LINKED, { val: 10, ack: true });
                await harness.changeAdapterConfig('grocy', {
                    native: {
                        ...(real ?? { url: fake.url, apiKey: KEY }),
                        pollInterval: 10,
                        batteryLinks: [{ enabled: true, batteryId: '2', stateId: LINKED }],
                    },
                });
                // an object of a task that no longer exists
                await harness.objects.setObjectAsync('grocy.0.tasks.999', {
                    type: 'channel',
                    common: { name: 'old' },
                    native: {},
                });
                // the same with a state that is logged
                for (const [id, custom] of [
                    ['tasks.998.dueDate', { 'history.0': { enabled: true } }],
                    ['tasks.998.complete', undefined],
                ]) {
                    await harness.objects.setObjectAsync(`grocy.0.${id}`, {
                        type: 'state',
                        common: { name: 'old', type: 'string', role: 'text', read: true, write: false, custom },
                        native: {},
                    });
                }
                await harness.startAdapterAndWait();
                await harness.enableSendTo();
                await waitFor('connection', () => getState('grocy.0.info.connection'));
            });
            after(() => fake?.close());

            it('creates objects and states', async () => {
                assert.match(await getState('grocy.0.info.version'), /^\d+\.\d+/);
                const due = JSON.parse(await getState('grocy.0.stock.due'));
                assert.equal(await getState('grocy.0.stock.dueCount'), due.length);
                assert.ok(due.length > 0);
                const chore = await getObject('grocy.0.chores.1');
                assert.equal(chore.common.name, 'Change towels in the bathroom');
                const button = await getObject('grocy.0.chores.1.execute');
                assert.equal(button.common.name.de, 'Ausführen');
                assert.equal(await getObject('grocy.0.tasks.999'), null, 'the old task is deleted');
                assert.equal(await getObject('grocy.0.tasks.998.complete'), null, 'the old button is deleted');
                assert.ok(await getObject('grocy.0.tasks.998.dueDate'), 'the state with a history is kept');
            });

            it('books a purchase and a consumption', async () => {
                const amount = async () =>
                    JSON.parse(await getState('grocy.0.stock.products')).find(item => item.name === 'Cookies').amount;
                const before = await amount();
                const bought = await command('stock.purchase', '{"product":"Cookies","amount":3}');
                assert.deepEqual([bought.ok, bought.product, bought.amount], [true, 'Cookies', 3]);
                await waitFor('3 more', async () => (await amount()) === before + 3);
                const consumed = await command('stock.consume', 'cookies');
                assert.deepEqual([consumed.ok, consumed.amount], [true, 1]);
                await waitFor('1 less', async () => (await amount()) === before + 2);
                const state = await harness.states.getStateAsync('grocy.0.stock.consume');
                assert.deepEqual([state.val, state.ack], ['cookies', true]);
            });

            it('reports a refused command and stays connected', async () => {
                const result = await command('stock.consume', '{"product":"Cookies","amount":99999}');
                assert.equal(result.ok, false);
                assert.match(result.error, /stock amount/);
                await waitFor('empty and acknowledged', async () => {
                    const state = await harness.states.getStateAsync('grocy.0.stock.consume');
                    return state.ack && state.val === '';
                });
                assert.equal(await getState('grocy.0.info.connection'), true);
            });

            it('adds a text to the shopping list', async () => {
                const count = await getState('grocy.0.shoppingLists.1.count');
                assert.equal((await command('shoppingLists.1.add', 'Flowers')).note, 'Flowers');
                await waitFor('1 more', async () => (await getState('grocy.0.shoppingLists.1.count')) === count + 1);
            });

            it('deletes a task when it is completed', async () => {
                const count = await getState('grocy.0.tasks.count');
                assert.equal((await command('tasks.2.complete', true)).task, 'Task2');
                await waitFor('deleted', async () => !(await getObject('grocy.0.tasks.2.complete')));
                assert.equal(await getObject('grocy.0.tasks.2'), null);
                assert.equal(await getState('grocy.0.tasks.count'), count - 1);
            });

            it('executes a chore', async () => {
                const last = await getState('grocy.0.chores.2.lastExecution');
                assert.equal((await command('chores.2.execute', true)).ok, true);
                await waitFor('executed', async () => (await getState('grocy.0.chores.2.lastExecution')) > last);
            });

            it('tracks a charge cycle when the linked battery is full again', async function () {
                this.timeout(30_000);
                await waitFor('low', async () => (await getState('grocy.0.batteries.2.low')) === true);
                const last = await getState('grocy.0.batteries.2.lastCharge');
                // only a request, not the value of the device; the answer of the adapter comes after it has seen it
                await harness.states.setStateAsync(LINKED, { val: 100, ack: false });
                await new Promise(resolve => setTimeout(resolve, 1500));
                await send('open', { product: 'Cookies' });
                assert.equal(await getState('grocy.0.batteries.2.low'), true);
                await harness.states.setStateAsync(LINKED, { val: 60, ack: true });
                await harness.states.setStateAsync(LINKED, { val: 100, ack: true });
                await waitFor('not low', async () => (await getState('grocy.0.batteries.2.low')) === false);
                await waitFor('charged', async () => (await getState('grocy.0.batteries.2.lastCharge')) > last);
            });

            it('answers messages', async () => {
                const batteries = await send('getBatteries', {});
                assert.equal(batteries[0].value, '1');
                const config = real ?? { url: fake.url, apiKey: KEY };
                const answer = await send('test', config);
                assert.equal(answer.result, 'connected');
                assert.match(answer.args[0], /^\d+\.\d+/);
                assert.match((await send('test', { ...config, apiKey: 'wrong' })).error, /API key/);
                assert.equal((await send('consume', { product: 'Caviar' })).error, 'There is no product "Caviar" in Grocy');
                assert.equal((await send('open', { product: 'Cookies' })).result.product, 'Cookies');
                assert.match((await send('nonsense', {})).error, /Unknown command/);
            });

            if (!real) {
                it('notices when Grocy is gone and comes back', async function () {
                    this.timeout(60_000);
                    const port = fake.server.address().port;
                    await fake.close();
                    assert.equal((await command('stock.consume', 'Cookies')).ok, false);
                    await waitFor('disconnected', async () => !(await getState('grocy.0.info.connection')));
                    await new Promise(resolve => fake.server.listen(port, '127.0.0.1', resolve));
                    await waitFor('connected', () => getState('grocy.0.info.connection'));
                });
            }
        });
    },
});
