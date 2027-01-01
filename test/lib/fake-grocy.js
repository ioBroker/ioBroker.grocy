const http = require('node:http');

const KEY = 'test-key';

/**
 * As much of Grocy as the adapter uses. The answers were recorded from Grocy 4.8.1 with its demo data, the commands
 * change them in the same way as Grocy does.
 */
class FakeGrocy {
    constructor() {
        this.data = structuredClone(require('../fixtures/grocy.json'));
        this.startedAt = Date.now();
        this.start = Date.parse(`${this.data['/system/time'].time_local.replace(' ', 'T')}Z`);
        /** All requests: [method, path, body] */
        this.requests = [];
        this.server = http.createServer((req, res) => this.handle(req, res));
    }

    async listen() {
        await new Promise(resolve => this.server.listen(0, '127.0.0.1', resolve));
        this.url = `http://127.0.0.1:${this.server.address().port}`;
        return this;
    }

    close() {
        this.server.closeAllConnections();
        return new Promise(resolve => this.server.close(resolve));
    }

    now() {
        return new Date(this.start + Date.now() - this.startedAt).toISOString().slice(0, 19).replace('T', ' ');
    }

    posts() {
        return this.requests.filter(([method]) => method === 'POST').map(([, path, body]) => [path, body]);
    }

    async handle(req, res) {
        let text = '';
        for await (const chunk of req) {
            text += chunk;
        }
        const answer = (status, body) => {
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(body === undefined ? '' : JSON.stringify(body));
        };
        if (req.headers['grocy-api-key'] !== KEY) {
            return answer(401);
        }
        const path = decodeURIComponent(req.url.replace(/^\/api/, '').replace(/\?.*$/, ''));
        const body = text ? JSON.parse(text) : undefined;
        this.requests.push([req.method, path, body]);
        try {
            if (req.method === 'GET') {
                return answer(200, this.get(path));
            }
            const result = this.post(path, body);
            this.data['/system/db-changed-time'] = { changed_time: this.now() };
            return answer(result === undefined ? 204 : 200, result);
        } catch (e) {
            return answer(400, { error_message: e.message });
        }
    }

    get(path) {
        if (path === '/system/time') {
            return { ...this.data[path], time_local: this.now() };
        }
        let match = /^\/stock\/products\/by-barcode\/(.+)$/.exec(path);
        if (match) {
            const code = this.data['/objects/product_barcodes'].find(item => item.barcode === match[1]);
            if (!code) {
                throw new Error(`No product with barcode ${match[1]} found`);
            }
            return this.details(code.product_id);
        }
        match = /^\/stock\/products\/(\d+)$/.exec(path);
        if (match) {
            return this.details(Number(match[1]));
        }
        if (!this.data[path]) {
            throw new Error(`Unknown path ${path}`);
        }
        return this.data[path];
    }

    details(id) {
        const product = this.data['/objects/products'].find(item => item.id === id);
        if (!product) {
            throw new Error('Product does not exist or is inactive');
        }
        return {
            product,
            product_barcodes: this.data['/objects/product_barcodes'].filter(item => item.product_id === id),
            qu_conversion_factor_purchase_to_stock: product.qu_id_purchase === product.qu_id_stock ? 1 : 10,
        };
    }

    post(path, body) {
        let match = /^\/stock\/products\/(\d+)\/(add|consume|open)$/.exec(path);
        if (match) {
            const entry = this.data['/stock'].find(item => item.product_id === Number(match[1]));
            if (match[2] !== 'open') {
                const amount = entry.amount + (match[2] === 'add' ? body.amount : -body.amount);
                if (amount < 0) {
                    throw new Error('Amount to be consumed cannot be > current stock amount');
                }
                entry.amount = amount;
                entry.amount_aggregated = amount;
            }
            return [{ best_before_date: body.best_before_date ?? '2027-02-01' }];
        }
        match = /^\/(chores|tasks|batteries)\/(\d+)\/(execute|complete|charge)$/.exec(path);
        if (match) {
            const key = { chores: 'chore_id', tasks: 'id', batteries: 'battery_id' }[match[1]];
            const entry = this.data[`/${match[1]}`].find(item => item[key] === Number(match[2]));
            if (match[1] === 'tasks') {
                this.data['/tasks'] = this.data['/tasks'].filter(item => item !== entry);
                return undefined;
            }
            entry.last_tracked_time = this.now();
            return { id: 1 };
        }
        const list = this.data['/objects/shopping_list'];
        const nextId = Math.max(0, ...list.map(item => item.id)) + 1;
        switch (path) {
            case '/objects/shopping_list':
                list.push({ id: nextId, product_id: null, qu_id: null, done: 0, ...body });
                return { created_object_id: nextId };
            case '/stock/shoppinglist/add-product':
                list.push({
                    id: nextId,
                    product_id: body.product_id,
                    shopping_list_id: body.list_id,
                    amount: body.product_amount,
                    note: body.note ?? null,
                    qu_id: null,
                    done: 0,
                });
                return undefined;
            case '/stock/shoppinglist/remove-product':
            case '/stock/shoppinglist/add-missing-products':
            case '/stock/shoppinglist/clear':
                return undefined;
            default:
                throw new Error(`Unknown path ${path}`);
        }
    }
}

module.exports = { FakeGrocy, KEY };
