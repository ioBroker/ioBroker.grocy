const DAY_MS = 24 * 3600 * 1000;
/** Grocy uses this date for "never" */
const NEVER = '2999-12-31';

/**
 * Time of the Grocy server. Its clock often runs in another time zone than ioBroker (e.g. UTC in a container), so all
 * comparisons use the texts of Grocy and this clock.
 */
export class ServerClock {
    private offset = 0;

    /**
     * @param timeLocal `time_local` of `/system/time`
     * @param now Time of this computer in ms
     */
    public sync(timeLocal: string, now = Date.now()): void {
        const server = Date.parse(`${timeLocal.replace(' ', 'T')}Z`);
        if (!Number.isNaN(server)) {
            this.offset = server - now;
        }
    }

    /**
     * The time as Grocy writes it: `YYYY-MM-DD HH:MM:SS`.
     *
     * @param now Time of this computer in ms
     */
    public text(now = Date.now()): string {
        return new Date(now + this.offset).toISOString().slice(0, 19).replace('T', ' ');
    }
}

/**
 * Cleans a date of Grocy: empty for "never" and for no date.
 *
 * @param value Date or date with time
 * @param dateOnly Leave out the time
 */
export function cleanDate(value: string | null | undefined, dateOnly = false): string {
    if (!value || value.startsWith(NEVER)) {
        return '';
    }
    return dateOnly ? value.slice(0, 10) : value;
}

/**
 * Days from today until the date, negative if it is over.
 *
 * @param date Date of Grocy
 * @param now Time of the server as text
 * @returns null without a date
 */
export function daysLeft(date: string, now: string): number | null {
    const from = Date.parse(now.slice(0, 10));
    const to = Date.parse(date.slice(0, 10));
    return Number.isNaN(from) || Number.isNaN(to) ? null : Math.round((to - from) / DAY_MS);
}
