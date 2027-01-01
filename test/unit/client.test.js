const assert = require('node:assert/strict');
const http = require('node:http');
const { apiUrl, GrocyClient } = require('../../build/lib/client');
const { FakeGrocy, KEY } = require('../lib/fake-grocy');

describe('apiUrl', () => {
    for (const [input, expected] of [
        ['192.168.1.5:9283', 'http://192.168.1.5:9283/api'],
        ['http://192.168.1.5:9283/', 'http://192.168.1.5:9283/api'],
        [' https://home.example/grocy/ ', 'https://home.example/grocy/api'],
        ['https://home.example/grocy/api/', 'https://home.example/grocy/api'],
        ['http://host/index.php', 'http://host/index.php/api'],
        ['grocy', 'http://grocy/api'],
        ['http://[fe80::1]:9283', 'http://[fe80::1]:9283/api'],
    ]) {
        it(`${input} -> ${expected}`, () => assert.equal(apiUrl(input), expected));
    }

    for (const input of ['', '   ', undefined, 'ftp://host', 'http://']) {
        it(`refuses ${JSON.stringify(input)}`, () => assert.throws(() => apiUrl(input), { name: 'GrocyError' }));
    }
});

describe('GrocyClient', () => {
    let server;
    let handler;
    let url;

    before(async () => {
        server = http.createServer((req, res) => handler(req, res));
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        url = `http://127.0.0.1:${server.address().port}`;
    });
    after(() => {
        server.closeAllConnections();
        server.close();
    });

    const answer = (status, body, headers = {}) => {
        handler = (req, res) => {
            res.writeHead(status, headers);
            res.end(body);
        };
    };

    it('sends the key and the body, reads the answer', async () => {
        let seen;
        handler = async (req, res) => {
            let text = '';
            for await (const chunk of req) {
                text += chunk;
            }
            seen = { method: req.method, url: req.url, key: req.headers['grocy-api-key'], text };
            res.end('[{"name":"Käse"}]');
        };
        const result = await new GrocyClient({ url, apiKey: 'abc' }).post('/x', { name: 'Öl' });
        assert.deepEqual(seen, { method: 'POST', url: '/api/x', key: 'abc', text: '{"name":"Öl"}' });
        assert.deepEqual(result, [{ name: 'Käse' }]);
    });

    it('returns null for an empty answer', async () => {
        answer(204);
        assert.equal(await new GrocyClient({ url, apiKey: 'abc' }).post('/x'), null);
    });

    it('reports an invalid key', async () => {
        answer(401);
        await assert.rejects(new GrocyClient({ url, apiKey: 'abc' }).get('/x'), { status: 401, message: /API key/ });
    });

    it('reports the error text of Grocy as a refused request', async () => {
        answer(400, '{"error_message":"Product does not exist"}');
        await assert.rejects(new GrocyClient({ url, apiKey: 'abc' }).get('/x'), {
            message: 'Product does not exist',
            isRejected: true,
        });
    });

    it('does not follow a redirect with the key', async () => {
        answer(302, '', { Location: 'https://other.example/login' });
        await assert.rejects(new GrocyClient({ url, apiKey: 'abc' }).get('/x'), {
            message: 'Redirected to https://other.example/login',
        });
    });

    it('recognizes a page that is not the API', async () => {
        answer(200, '<html></html>');
        await assert.rejects(new GrocyClient({ url, apiKey: 'abc' }).get('/x'), { message: /not from the API/ });
    });

    it('gives up after the timeout, also if the answer only trickles in', async () => {
        handler = (req, res) => {
            res.writeHead(200);
            const timer = setInterval(() => res.write(' '), 20);
            res.on('close', () => clearInterval(timer));
        };
        await assert.rejects(new GrocyClient({ url, apiKey: 'abc', timeoutMs: 150 }).get('/x'), {
            name: 'GrocyError',
            isRejected: false,
        });
    });

    it('reports a closed port with a text', async () => {
        await assert.rejects(new GrocyClient({ url: 'http://127.0.0.1:1', apiKey: 'abc' }).get('/x'), e => {
            assert.ok(e.message, 'the message is not empty');
            return true;
        });
    });

    it('close() aborts a running request and refuses new ones', async () => {
        handler = () => undefined;
        const client = new GrocyClient({ url, apiKey: 'abc' });
        const running = client.get('/x');
        setTimeout(() => client.close(), 30);
        await assert.rejects(running, { message: 'stopped' });
        await assert.rejects(client.get('/x'), { message: 'stopped' });
    });

    it('works with the recorded Grocy', async () => {
        const grocy = await new FakeGrocy().listen();
        const info = await new GrocyClient({ url: grocy.url, apiKey: KEY }).get('/system/info');
        assert.equal(info.grocy_version.Version, '4.8.1');
        await grocy.close();
    });
});
