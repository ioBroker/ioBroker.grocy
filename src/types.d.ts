import type { BatteryLink } from './lib/battery-link';

declare global {
    namespace ioBroker {
        interface AdapterConfig {
            url: string;
            apiKey: string;
            ignoreCertificate: boolean;
            pollInterval: number;
            dueSoonDays: number;
            batteryLinks: BatteryLink[];
        }
    }
}

export {};
