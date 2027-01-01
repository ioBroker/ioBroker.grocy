/** The parts of the answers of the Grocy API that the adapter uses. */

export interface ApiSystemInfo {
    grocy_version: { Version: string; ReleaseDate: string };
}

export interface ApiTime {
    /** Time of the server, `YYYY-MM-DD HH:MM:SS` */
    time_local: string;
}

export interface ApiProduct {
    id: number;
    name: string;
    active?: number;
    location_id: number | null;
    qu_id_stock: number;
    qu_id_purchase: number;
    enable_tare_weight_handling?: number;
    quick_consume_amount?: number;
    quick_open_amount?: number;
}

export interface ApiBarcode {
    product_id: number;
    barcode: string;
    /** Amount in one package, in `qu_id` */
    amount: number | null;
    qu_id: number | null;
}

export interface ApiProductDetails {
    product: ApiProduct;
    product_barcodes?: ApiBarcode[];
    /** How many stock units are in one purchase unit, null without a conversion */
    qu_conversion_factor_purchase_to_stock?: number | null;
}

export interface ApiStockItem {
    product_id: number;
    amount: number;
    amount_aggregated: number;
    amount_opened: number;
    amount_opened_aggregated: number;
    is_aggregated_amount: number | boolean;
    best_before_date: string | null;
    product: ApiProduct;
}

export interface ApiMissing {
    id: number;
    name: string;
    amount_missing: number;
    is_partly_in_stock: number | boolean;
}

export interface ApiVolatile {
    due_products: ApiStockItem[];
    overdue_products: ApiStockItem[];
    expired_products: ApiStockItem[];
    missing_products: ApiMissing[];
}

export interface ApiNamed {
    id: number;
    name: string;
    name_plural?: string | null;
}

export interface ApiShoppingItem {
    id: number;
    shopping_list_id: number;
    product_id: number | null;
    note: string | null;
    amount: number;
    qu_id: number | null;
    done: number;
}

export interface ApiUser {
    display_name: string;
}

export interface ApiChore {
    chore_id: number;
    chore_name: string;
    last_tracked_time: string | null;
    next_estimated_execution_time: string | null;
    track_date_only: number | boolean;
    next_execution_assigned_user?: ApiUser | null;
}

export interface ApiTask {
    id: number;
    name: string;
    due_date: string | null;
    done: number;
    assigned_to_user?: ApiUser | null;
    category?: ApiNamed | null;
}

export interface ApiBatteryStatus {
    battery_id: number;
    last_tracked_time: string | null;
    next_estimated_charge_time: string | null;
}

export interface ApiBattery extends ApiNamed {
    used_in: string | null;
    active?: number;
}

/** Everything that is read from Grocy in one go. Parts that are switched off in Grocy are null. */
export interface Snapshot {
    stock: { items: ApiStockItem[]; volatile: ApiVolatile } | null;
    shopping: { lists: ApiNamed[]; items: ApiShoppingItem[] } | null;
    chores: ApiChore[] | null;
    tasks: ApiTask[] | null;
    batteries: { status: ApiBatteryStatus[]; details: ApiBattery[] } | null;
    products: ApiProduct[];
    units: ApiNamed[];
    locations: ApiNamed[];
}
