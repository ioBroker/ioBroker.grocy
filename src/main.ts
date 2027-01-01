import * as utils from '@iobroker/adapter-core';
import { join } from 'node:path';
import { Actions, type Input, isCommand, parseInput, type Result } from './lib/actions';
import type { ApiSystemInfo, ApiTime, Snapshot } from './lib/api-types';
import { isLow, isMeasured, validLinks } from './lib/battery-link';
import { GrocyClient, GrocyError } from './lib/client';
import { ServerClock } from './lib/dates';
import { buildView, featureEnabled } from './lib/model';
import { buildObjects, DATA_FOLDERS, type ObjectDef, removableIds } from './lib/objects';

/** Read everything at least this often, even if Grocy reports no change. */
const FULL_REFRESH_MS = 3600_000;
/** The time of the last change has a resolution of one second: read again if it is as young as this. */
const YOUNG_CHANGE_MS = 2000;

const COMMAND_STATES: { pattern: RegExp; command: string; field: string }[] = [
    { pattern: /^stock\.(consume|purchase|open)$/, command: '', field: '' },
    { pattern: /^shoppingLists\.(\d+)\.add$/, command: 'addToShoppingList', field: 'list' },
    { pattern: /^shoppingLists\.(\d+)\.addMissing$/, command: 'addMissingProducts', field: 'list' },
    { pattern: /^shoppingLists\.(\d+)\.removeDone$/, command: 'removeDoneEntries', field: 'list' },
    { pattern: /^chores\.(\d+)\.execute$/, command: 'executeChore', field: 'chore' },
    { pattern: /^tasks\.(\d+)\.complete$/, command: 'completeTask', field: 'task' },
    { pattern: /^batteries\.(\d+)\.charge$/, command: 'chargeBattery', field: 'battery' },
];

interface Low {
    low: boolean | null;
    /** Since when, in ms */
    since: number;
}

class Grocy extends utils.Adapter {
    private client: GrocyClient | null = null;
    private actions: Actions | null = null;
    private translator: Awaited<ReturnType<typeof utils.I18n.init>> | null = null;
    private readonly clock = new ServerClock();
    private snapshot: Snapshot | null = null;
    private snapshotDay = '';
    private snapshotAt = 0;
    /** `db-changed-time` of the snapshot, empty if it has to be read again */
    private changedTime = '';
    private grocyVersion = '';

    /** IDs of all existing objects below the data folders */
    private existing = new Set<string>();
    /** Those of them that are only kept because of the settings of the user */
    private kept = new Set<string>();
    private readonly written = new Map<string, { common: string; value?: ioBroker.StateValue }>();

    private links: { batteryId: number; stateId: string }[] = [];
    private readonly linkValues = new Map<string, unknown>();
    private readonly low = new Map<number, Low>();
    private readonly unknownBatteries = new Set<number>();

    private pollTimer: ioBroker.Timeout | undefined;
    /** Commands and polls run one after the other */
    private queue: Promise<unknown> = Promise.resolve();
    private isOnline = false;
    private lastProblem = '';
    private unloading = false;

    public constructor(options: Partial<utils.AdapterOptions> = {}) {
        super({ ...options, name: 'grocy' });
        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('message', this.onMessage.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    private async onReady(): Promise<void> {
        await this.setState('info.connection', false, true);
        this.translator = await utils.I18n.init(join(__dirname, '..', 'admin'), this);

        if (!this.config.url || !this.config.apiKey) {
            this.log.warn('Enter the address and the API key of Grocy in the instance settings');
            return;
        }
        try {
            this.client = new GrocyClient(this.config);
        } catch (e) {
            this.log.error((e as Error).message);
            return;
        }
        this.actions = new Actions(this.client, () => this.snapshot);

        for (const id of Object.keys(await this.getAdapterObjectsAsync())) {
            const local = id.substring(this.namespace.length + 1);
            if (DATA_FOLDERS.includes(local.split('.')[0])) {
                this.existing.add(local);
            }
        }
        await this.prepareLinks();
        for (const id of ['stock.*', 'shoppingLists.*', 'chores.*', 'tasks.*', 'batteries.*']) {
            this.subscribeStates(id);
        }
        await this.enqueue(() => this.poll());
    }

    private async prepareLinks(): Promise<void> {
        for (const link of validLinks(this.config.batteryLinks)) {
            if (this.low.has(link.batteryId)) {
                this.log.warn(`Battery ${link.batteryId} is linked more than once, ${link.stateId} is ignored`);
                continue;
            }
            const last = await this.getStateAsync(`batteries.${link.batteryId}.low`);
            this.low.set(link.batteryId, {
                low: typeof last?.val === 'boolean' ? last.val : null,
                since: last?.lc ?? Date.now(),
            });
            this.links.push(link);
            await this.subscribeForeignStatesAsync(link.stateId);
            this.keepLinkValue(link.stateId, await this.getForeignStateAsync(link.stateId));
        }
    }

    /** Values with a bad quality and mere requests say nothing about the battery. */
    private keepLinkValue(id: string, state: ioBroker.State | null | undefined): void {
        if (state && !state.q && state.val !== null && isMeasured(id, state)) {
            this.linkValues.set(id, state.val);
        }
    }

    private enqueue<T>(job: () => Promise<T>): Promise<T> {
        const run = this.queue.then(job);
        this.queue = run.catch(() => undefined);
        return run;
    }

    /** Asks Grocy for changes and starts the timer for the next time. Never throws. */
    private async poll(force = false): Promise<void> {
        if (this.unloading) {
            return;
        }
        this.clearTimeout(this.pollTimer);
        try {
            await this.update(force);
            if (await this.checkLinks()) {
                await this.update(true);
            }
            if (!this.isOnline) {
                this.log.info(`Connected to Grocy ${this.grocyVersion}`);
                this.isOnline = true;
                this.lastProblem = '';
                await this.setState('info.connection', true, true);
            }
        } catch (e) {
            if (this.unloading) {
                return;
            }
            const message = (e as Error).message;
            if (message !== this.lastProblem) {
                this.lastProblem = message;
                this.log.warn(`Cannot read the data of Grocy: ${message}`);
            }
            this.isOnline = false;
            // the connection was lost: read everything when it is back
            this.changedTime = '';
            await this.setState('info.connection', false, true);
        }
        if (!this.unloading) {
            const seconds = Math.min(Math.max(Number(this.config.pollInterval) || 60, 10), 86_400);
            this.pollTimer = this.setTimeout(() => void this.enqueue(() => this.poll()), seconds * 1000);
        }
    }

    private async update(force: boolean): Promise<void> {
        const client = this.client!;
        // read before the data: a change in the meantime is then found with the next poll
        const { changed_time: changedTime } = await client.get<{ changed_time: string }>('/system/db-changed-time');
        if (
            force ||
            !this.snapshot ||
            changedTime !== this.changedTime ||
            this.clock.text().slice(0, 10) !== this.snapshotDay ||
            Date.now() - this.snapshotAt > FULL_REFRESH_MS
        ) {
            this.clock.sync((await client.get<ApiTime>('/system/time')).time_local);
            const isYoung = changedTime >= this.clock.text(Date.now() - YOUNG_CHANGE_MS);
            this.snapshot = await this.load(client);
            this.snapshotDay = this.clock.text().slice(0, 10);
            this.snapshotAt = Date.now();
            this.changedTime = isYoung ? '' : changedTime;
        }
        // also without a change: chores become overdue with the time
        await this.publish();
    }

    /** One request after the other: every request writes to the SQLite database of Grocy. */
    private async load(client: GrocyClient): Promise<Snapshot> {
        const info = await client.get<ApiSystemInfo>('/system/info');
        if (info.grocy_version.Version !== this.grocyVersion) {
            this.grocyVersion = info.grocy_version.Version;
            await this.setState('info.version', this.grocyVersion, true);
        }
        const config = await client.get<Record<string, unknown>>('/system/config');
        const configured = Number(this.config.dueSoonDays ?? 5);
        const days = Number.isInteger(configured) && configured > 0 ? configured : 5;
        return {
            stock: featureEnabled(config, 'STOCK')
                ? {
                      items: await client.get('/stock'),
                      volatile: await client.get(`/stock/volatile?due_soon_days=${days}`),
                  }
                : null,
            shopping: featureEnabled(config, 'SHOPPINGLIST')
                ? {
                      lists: await client.get('/objects/shopping_lists'),
                      items: await client.get('/objects/shopping_list'),
                  }
                : null,
            chores: featureEnabled(config, 'CHORES') ? await client.get('/chores') : null,
            tasks: featureEnabled(config, 'TASKS') ? await client.get('/tasks') : null,
            batteries: featureEnabled(config, 'BATTERIES')
                ? { status: await client.get('/batteries'), details: await client.get('/objects/batteries') }
                : null,
            products: await client.get('/objects/products'),
            units: await client.get('/objects/quantity_units'),
            locations: await client.get('/objects/locations'),
        };
    }

    private async publish(): Promise<void> {
        const view = buildView(this.snapshot!, this.clock.text());
        const low = new Map([...this.low].map(([id, entry]) => [id, entry.low]));
        const defs = buildObjects(view, key => this.translator!.getTranslatedObject(key), low);
        for (const def of defs) {
            await this.writeObject(def);
        }
        const wanted = new Set(defs.map(def => def.id));
        await this.removeObjects([...this.existing].filter(id => !wanted.has(id)));
    }

    private async removeObjects(obsolete: string[]): Promise<void> {
        const configured: string[] = [];
        for (const id of obsolete) {
            this.written.delete(id);
            const custom = (await this.getObjectAsync(id))?.common.custom;
            if (custom && Object.values(custom).some(settings => !!settings)) {
                configured.push(id);
                if (!this.kept.has(id)) {
                    this.kept.add(id);
                    this.log.info(`${id} no longer exists in Grocy, but is kept because of its custom settings`);
                }
            }
        }
        for (const id of removableIds(obsolete, configured)) {
            await this.delObjectAsync(id);
            this.existing.delete(id);
            this.kept.delete(id);
        }
    }

    /** Writes only what has changed. */
    private async writeObject(def: ObjectDef): Promise<void> {
        const common = JSON.stringify(def.common);
        let last = this.written.get(def.id);
        if (last?.common !== common) {
            await this.extendObjectAsync(def.id, {
                type: def.type,
                common: def.common,
                native: {},
            });
            last = { common };
            this.written.set(def.id, last);
            this.existing.add(def.id);
        }
        if (def.value !== undefined && last.value !== def.value) {
            await this.setStateChangedAsync(def.id, def.value, true);
            last.value = def.value;
        }
    }

    /**
     * Compares the linked states with the batteries of Grocy: a battery that was low and is full again was charged.
     *
     * @returns true if a charge cycle was written to Grocy
     */
    private async checkLinks(): Promise<boolean> {
        let changed = false;
        let tracked = false;
        for (const { batteryId, stateId } of this.links) {
            const status = this.snapshot?.batteries?.status.find(battery => battery.battery_id === batteryId);
            if (!status) {
                if (!this.unknownBatteries.has(batteryId)) {
                    this.unknownBatteries.add(batteryId);
                    this.log.warn(`Battery ${batteryId}, linked with ${stateId}, does not exist in Grocy`);
                }
                continue;
            }
            const last = this.low.get(batteryId)!;
            const low = isLow(this.linkValues.get(stateId), last.low);
            if (low === null || low === last.low) {
                continue;
            }
            // not if the user has already tracked the new battery in Grocy
            if (last.low && (status.last_tracked_time ?? '') < this.clock.text(last.since)) {
                // without a connection the battery stays low, so the next poll tries again
                try {
                    const result = await this.actions!.run('chargeBattery', { battery: batteryId });
                    this.log.info(`Charge cycle of "${result.battery}" tracked, ${stateId} is no longer low`);
                    tracked = true;
                } catch (e) {
                    if (!(e instanceof GrocyError) || !e.isRejected) {
                        throw e;
                    }
                    this.log.warn(`Grocy refused the charge cycle of battery ${batteryId}: ${e.message}`);
                }
            }
            this.low.set(batteryId, { low, since: Date.now() });
            changed = true;
        }
        if (changed && !tracked) {
            await this.publish();
        }
        return tracked;
    }

    private onStateChange(id: string, state: ioBroker.State | null | undefined): void {
        const linked = this.links.filter(link => link.stateId === id);
        if (linked.length) {
            this.keepLinkValue(id, state);
            const isNews = linked.some(({ batteryId }) => {
                const last = this.low.get(batteryId)!.low;
                const low = isLow(this.linkValues.get(id), last);
                return low !== null && low !== last;
            });
            if (isNews && this.snapshot) {
                void this.enqueue(() => this.poll());
            }
        }
        if (!state || state.ack || !id.startsWith(`${this.namespace}.`)) {
            return;
        }
        const local = id.substring(this.namespace.length + 1);
        for (const { pattern, command, field } of COMMAND_STATES) {
            const match = pattern.exec(local);
            if (!match) {
                continue;
            }
            const isText = !field || command === 'addToShoppingList';
            if (isText ? state.val === null || state.val === '' : !state.val) {
                // nothing to do, e.g. a button that is released
                return;
            }
            void this.enqueue(async () => {
                let ok = true;
                try {
                    await this.runCommand(command || match[1], () => ({
                        ...(field ? { [field]: Number(match[1]) } : {}),
                        ...(isText ? parseInput(state.val) : {}),
                    }));
                } catch {
                    ok = false;
                }
                // a completed task and its button no longer exist
                if (!this.unloading && this.existing.has(local)) {
                    await this.setState(local, ok ? state.val : isText ? '' : false, true);
                }
            });
            return;
        }
    }

    /** Runs a command, writes its result to `info.lastCommand` and reads the new data. */
    private async runCommand(command: string, input: () => Input): Promise<Result> {
        let report: Record<string, unknown>;
        try {
            if (!this.actions || !this.snapshot) {
                throw new Error('No connection to Grocy');
            }
            const result = await this.actions.run(command, input());
            report = { command, ok: true, ...result };
            this.log.debug(`${command}: ${JSON.stringify(result)}`);
            await this.setState('info.lastCommand', JSON.stringify(report), true);
            await this.poll(true);
            return result;
        } catch (e) {
            if (!this.unloading) {
                this.log.warn(`Command "${command}" failed: ${(e as Error).message}`);
                report = { command, ok: false, error: (e as Error).message };
                await this.setState('info.lastCommand', JSON.stringify(report), true);
            }
            throw e;
        }
    }

    private async onMessage(obj: ioBroker.Message): Promise<void> {
        if (!obj?.command) {
            return;
        }
        let answer: unknown;
        try {
            answer = await this.answer(obj.command, obj.message);
        } catch (e) {
            answer = { error: (e as Error).message };
        }
        if (obj.callback) {
            this.sendTo(obj.from, obj.command, answer, obj.callback);
        }
    }

    private async answer(command: string, message: any): Promise<unknown> {
        if (command === 'test') {
            const client = new GrocyClient({
                url: message?.url,
                apiKey: message?.apiKey,
                ignoreCertificate: !!message?.ignoreCertificate,
                timeoutMs: 8000,
            });
            const info = await client.get<ApiSystemInfo>('/system/info');
            // both, this and the texts of the errors, are translated by the admin
            return { result: 'connected', args: [info.grocy_version.Version] };
        }
        if (command === 'getBatteries') {
            return (this.snapshot?.batteries?.details ?? []).map(battery => ({
                value: String(battery.id),
                label: battery.used_in ? `${battery.name} (${battery.used_in})` : battery.name,
            }));
        }
        if (isCommand(command)) {
            const input = typeof message === 'object' && message !== null ? (message as Input) : parseInput(message);
            return { result: await this.enqueue(() => this.runCommand(command, () => input)) };
        }
        throw new Error(`Unknown command "${command}"`);
    }

    private onUnload(callback: () => void): void {
        this.unloading = true;
        this.clearTimeout(this.pollTimer);
        this.client?.close();
        this.setState('info.connection', false, true)
            .catch(() => undefined)
            .finally(callback);
    }
}

if (require.main !== module) {
    module.exports = (options: Partial<utils.AdapterOptions> | undefined) => new Grocy(options);
} else {
    (() => new Grocy())();
}
