const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { apiUrl } = require('../../build/lib/client');

const folder = path.join(__dirname, '..', '..', 'admin', 'i18n');
const words = Object.fromEntries(
    fs.readdirSync(folder).map(file => [file, JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8'))]),
);

describe('translations', () => {
    it('have the same keys in all languages', () => {
        const keys = Object.keys(words['en.json']);
        for (const file of Object.keys(words)) {
            assert.deepEqual(Object.keys(words[file]), keys, file);
        }
    });

    it('contain the errors the connection test shows', () => {
        assert.throws(
            () => apiUrl(''),
            e => e.message in words['en.json'],
        );
        const source = fs.readFileSync(path.join(__dirname, '..', '..', 'build', 'lib', 'client.js'), 'utf8');
        for (const text of ['The API key is not valid', 'The answer is not from the API of Grocy, check the address']) {
            assert.ok(source.includes(text) && text in words['en.json'], text);
        }
    });
});
