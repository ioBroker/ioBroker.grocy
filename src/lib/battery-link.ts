/** Connects the battery state of an ioBroker device with a battery in Grocy. */
export interface BatteryLink {
    enabled?: boolean;
    /** ID of the battery in Grocy, the select of the admin stores it as string */
    batteryId: number | string;
    /** State with the charge in percent, or a low battery indicator */
    stateId: string;
}

/** From this charge on a battery is low. */
export const LOW_PERCENT = 20;
/** From this charge on a low battery counts as charged or replaced. */
export const CHARGED_PERCENT = 80;

/**
 * Is the battery low? Between the two limits it stays what it was, so a charge that moves around one limit does not
 * count as a new battery.
 *
 * @param value Value of the linked state: percent or the low battery indicator
 * @param wasLow The last result, null if there is none
 * @returns null if the value says nothing
 */
export function isLow(value: unknown, wasLow: boolean | null): boolean | null {
    if (typeof value === 'boolean') {
        return value;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
        if (value <= LOW_PERCENT) {
            return true;
        }
        if (value >= CHARGED_PERCENT) {
            return false;
        }
        return wasLow ?? false;
    }
    return null;
}

/**
 * Does the value come from the device? A value that is not acknowledged is normally only a request to the adapter that
 * owns the state. But some adapters write their own states that way, and nobody acknowledges the states of the user.
 *
 * @param id ID of the linked state
 * @param state Its new value
 * @param state.ack Is the value acknowledged
 * @param state.from Who wrote the value
 */
export function isMeasured(id: string, state: { ack: boolean; from?: string }): boolean {
    const [adapter, instance] = id.split('.');
    return (
        state.ack ||
        adapter === '0_userdata' ||
        adapter === 'javascript' ||
        state.from === `system.adapter.${adapter}.${instance}`
    );
}

/**
 * The usable links of the configuration.
 *
 * @param links Table of the instance settings
 */
export function validLinks(links: BatteryLink[] | undefined): { batteryId: number; stateId: string }[] {
    return (Array.isArray(links) ? links : [])
        .filter(link => link && link.enabled !== false && link.stateId)
        .map(link => ({ batteryId: Number(link.batteryId), stateId: link.stateId }))
        .filter(link => Number.isInteger(link.batteryId) && link.batteryId > 0);
}
