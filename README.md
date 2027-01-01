![Logo](admin/grocy.svg)

# ioBroker.grocy

[![Test and Release](https://github.com/ioBroker/ioBroker.grocy/actions/workflows/test-and-release.yml/badge.svg)](https://github.com/ioBroker/ioBroker.grocy/actions/workflows/test-and-release.yml)

**Connects ioBroker with [Grocy](https://grocy.info), the self-hosted groceries and household management.**

- What is in stock, what is due soon, overdue, expired or below the minimum stock
- Consume, purchase and open products, by name or barcode
- Shopping lists: read them, add products or any text
- Chores and tasks: see what is overdue, track them as done
- Batteries: the adapter tracks a charge cycle in Grocy when a low battery of an ioBroker device is full again

The adapter talks only to your own Grocy. It was developed and tested with Grocy 4.8.1.

## Configuration

1. Create an API key in Grocy: wrench icon at the top right, **Manage API keys**, **Add**.
2. Enter the address of Grocy and the key in the instance settings and press **Test connection**.

| Setting                            | Description                                                                                      |
|------------------------------------|--------------------------------------------------------------------------------------------------|
| Address of Grocy                   | Address as in the browser, e.g. `http://192.168.1.5:9283` or `https://home.example/grocy`        |
| API key                            | Stored encrypted                                                                                 |
| Accept self-signed certificates    | Only for `https`                                                                                 |
| Check for changes every (seconds)  | One small request. The data is only read if something has changed in Grocy, and once per hour     |
| Due soon: days before the due date | For `stock.due` and `stock.dueCount`                                                             |
| Batteries                          | Links states of ioBroker with batteries of Grocy, see [below](#batteries)                        |

If Grocy runs without URL rewriting (`DISABLE_URL_REWRITING`), add `/index.php` to the address.

## States

Parts that are switched off in the settings of Grocy (feature flags) are not created.

If something is deleted in Grocy, its objects are deleted, too. Objects with custom settings, e.g. for the history, stay
until these settings are removed.

| State                                                   | Description                                                               |
|---------------------------------------------------------|---------------------------------------------------------------------------|
| `info.connection`                                       | Grocy answers and accepts the key                                         |
| `info.version`                                          | Version of Grocy                                                          |
| `info.lastCommand`                                      | Result of the last command as JSON, see [below](#result-of-a-command)     |
| `stock.count`, `.dueCount`, `.overdueCount`, `.expiredCount`, `.missingCount` | Number of products                                  |
| `stock.products`, `.due`, `.overdue`, `.expired`, `.missing` | Products as JSON, e.g. for a table in vis                            |
| `stock.consume`, `.purchase`, `.open`                   | Commands, see [below](#commands)                                          |
| `shoppingLists.<id>.count`, `.openCount`, `.items`      | Entries of the list, `items` is JSON                                      |
| `shoppingLists.<id>.add`                                | Adds a product or a text                                                  |
| `shoppingLists.<id>.addMissing`                         | Button: adds the products below the minimum stock                         |
| `shoppingLists.<id>.removeDone`                         | Button: removes the entries that are ticked off                           |
| `chores.count`, `.overdueCount`, `.list`                | All chores, `list` is JSON                                                |
| `chores.<id>.lastExecution`, `.nextExecution`, `.overdue`, `.assignedTo` | One chore                                                |
| `chores.<id>.execute`                                   | Button: tracks the execution                                              |
| `tasks.count`, `.overdueCount`, `.list`                 | Open tasks, `list` is JSON                                                |
| `tasks.<id>.dueDate`, `.overdue`, `.category`, `.assignedTo` | One task. It disappears when it is done                              |
| `tasks.<id>.complete`                                   | Button: marks the task as done                                            |
| `batteries.count`, `.overdueCount`, `.list`             | All batteries, `list` is JSON                                             |
| `batteries.<id>.usedIn`, `.lastCharge`, `.nextCharge`, `.overdue` | One battery                                                     |
| `batteries.<id>.charge`                                 | Button: tracks a charge cycle                                             |
| `batteries.<id>.low`                                    | Only for linked batteries: the battery of the device is low               |

In Grocy a product is **overdue** when its best before date is over, and **expired** when its expiration date is over.
Dates are texts as in Grocy (`2027-01-31` or `2027-01-31 18:00:00`, in the time zone of the Grocy server). They are
empty if there is no date.

## Commands

Write into a command state with `ack = false`:

- **Name or barcode** of a product, e.g. `Milk` or `4006381333931`. Upper and lower case do not matter. A text of
  digits only is always a barcode.
- **JSON** for all options, e.g. `{"product": "Milk", "amount": 2, "bestBefore": "2027-02-15"}`

| Command                  | Fields                                                                                 |
|--------------------------|----------------------------------------------------------------------------------------|
| `stock.consume`          | `product` or `barcode`, `amount`, `spoiled`                                            |
| `stock.purchase`         | `product` or `barcode`, `amount`, `bestBefore` (`YYYY-MM-DD` or `never`), `price`      |
| `stock.open`             | `product` or `barcode`, `amount`                                                       |
| `shoppingLists.<id>.add` | `product`, `barcode` or `note`, `amount`                                               |

- `product` is the name (text) or the ID (number).
- `amount` is in the **stock unit** of the product. Without an amount, `consume` and `open` take the quick amount of the
  product, `purchase` takes the content of the scanned package or one purchase unit, as on the purchase page of Grocy.
- `price` is the price per stock unit.
- Without `bestBefore` Grocy uses the default of the product. **If the product has no default, Grocy uses today**, so the
  product is due immediately.
- A text on the shopping list that is no product is added as a note.

### Result of a command

`info.lastCommand` contains what was booked, or the error:

```json
{ "command": "purchase", "ok": true, "product": "Milk", "amount": 2, "bestBefore": "2027-02-15" }
{ "command": "consume", "ok": false, "error": "There is no product \"Caviar\" in Grocy" }
```

### Commands from scripts

`sendTo` has the same commands and some more, and returns the result directly:

```js
sendTo('grocy.0', 'consume', { barcode: '4006381333931' }, answer => {
    if (answer.error) {
        log(answer.error, 'warn');
    } else {
        log(`${answer.result.amount} x ${answer.result.product} consumed`);
    }
});
```

| Command                                                 | Fields                                                     |
|---------------------------------------------------------|------------------------------------------------------------|
| `consume`, `purchase`, `open`                           | As above                                                   |
| `addToShoppingList`                                     | `product`, `barcode` or `note`, `amount`, `list`           |
| `removeFromShoppingList`                                | `product` or `barcode`, `amount`, `list`                   |
| `addMissingProducts`, `removeDoneEntries`               | `list`                                                     |
| `executeChore`                                          | `chore`, `skipped`                                         |
| `completeTask`                                          | `task`                                                     |
| `chargeBattery`                                         | `battery`                                                  |

`list`, `chore`, `task` and `battery` are an ID or a name. Without `list` the first list (ID 1) is used.

## Batteries

Link the battery state of a device with a battery in Grocy in the tab **Batteries** of the settings. The state can be

- a charge in percent: low from 20 %, full again from 80 %, or
- a low battery indicator: `true` is low, `false` is good.

When a low battery is full again, the adapter tracks a charge cycle in Grocy. It does not if you have already tracked
it there yourself. This also works if the battery was changed while the adapter was not running.

Only acknowledged values count. States below `0_userdata.0` and `javascript.X`, and values that the owner of the state
wrote itself, count without it, too.

Some devices report a low battery only for some hours, for example on a cold night. With an indicator this looks like a
new battery. Use the charge in percent if the device has one.

## Credits

Grocy is a project of Bernd Bestel. Its logo is used under the MIT License of Grocy.

## Changelog
<!--
    Placeholder for the next version (at the beginning of the line):
    ### **WORK IN PROGRESS**
-->
### **WORK IN PROGRESS**
- (@GermanBluefox) Objects with custom settings, e.g. for the history, are no longer deleted
- (@GermanBluefox) Linked battery states only count if the value is acknowledged

### 0.0.2 (2027-01-01)
- (@GermanBluefox) Node.js 22.22.2 or newer is required
- (@GermanBluefox) The types are checked in the tests on GitHub

### 0.0.1 (2027-01-01)
- (@GermanBluefox) initial release

## License

MIT License

Copyright (c) 2027 Denis Haev <dogafox@gmail.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
