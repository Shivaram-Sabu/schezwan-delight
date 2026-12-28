export type SalesPeriod = 'day' | 'week' | 'month';

export type TimestampLike =
  | string
  | number
  | Date
  | { toDate: () => Date }
  | { seconds: number; nanoseconds?: number };

export interface OrderItem {
  id?: string;
  name?: string;
  price?: number;
  qty?: number;
  portion?: string;
  orderType?: string;
}

export interface OrderRecord {
  id: string;
  table_id: string;
  wave_total: number;
  status: string;
  bill_number?: number | null;
  bill_date?: string | null;
  items_json?: string;
  notes?: string;
  wok_notes?: string;
  createdAt?: TimestampLike;
  created_at?: TimestampLike;
  timestamp?: TimestampLike;
}

export interface DateRange {
  start: Date;
  end: Date;
  startMs: number;
  endMs: number;
}

export interface RevenueStats {
  totalRevenue: number;
  orderCount: number;
  averageOrderValue: number;
}

export interface TopSellingItem {
  key: string;
  name: string;
  qty: number;
  revenue: number;
  hasRevenue: boolean;
  portions: Record<string, number>;
}

export interface DailyBreakdownRow {
  dayKey: string;
  dateLabel: string;
  orderCount: number;
  revenue: number;
}

export interface ItemDayBreakdown {
  dayKey: string;
  dateLabel: string;
  qty: number;
  revenue: number;
  hasRevenue: boolean;
}

export interface ItemOrderBreakdown {
  orderId: string;
  billLabel: string;
  shortOrderId: string;
  timeLabel: string;
  tableId: string;
  qty: number;
  revenue: number;
  hasRevenue: boolean;
  portions: Record<string, number>;
}

export const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SHORT_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const FULL_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const pad2 = (n: number): string => String(n).padStart(2, '0');

export const parseOrderItems = (itemsJson?: string): OrderItem[] => {
  if (!itemsJson || typeof itemsJson !== 'string') return [];
  try {
    const parsed = JSON.parse(itemsJson);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

export const parseOrderDate = (order: OrderRecord): Date | null => {
  const raw = order.createdAt ?? order.created_at ?? order.timestamp;
  if (raw === null || raw === undefined) return null;

  let date: Date;
  if (typeof raw === 'object') {
    if ('toDate' in raw && typeof raw.toDate === 'function') {
      date = raw.toDate();
    } else if ('seconds' in raw && typeof raw.seconds === 'number') {
      date = new Date(raw.seconds * 1000);
    } else if (raw instanceof Date) {
      date = raw;
    } else {
      return null;
    }
  } else if (typeof raw === 'string' || typeof raw === 'number') {
    date = new Date(raw);
  } else {
    return null;
  }

  return Number.isNaN(date.getTime()) ? null : date;
};

export const getDayKey = (date: Date): string =>
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;

export const getMonthKey = (date: Date): string =>
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;

export const getDayRange = (date: Date): DateRange => {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
  const end = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
  return { start, end, startMs: start.getTime(), endMs: end.getTime() };
};

/**
 * Calendar week: Monday 00:00:00.000 through Sunday 23:59:59.999 (local timezone).
 */
export const getWeekRange = (date: Date): DateRange => {
  const dayOfWeek = date.getDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate() + diffToMonday, 0, 0, 0, 0);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6, 23, 59, 59, 999);
  return { start, end, startMs: start.getTime(), endMs: end.getTime() };
};

/**
 * Calendar month: 1st at 00:00:00.000 through last day at 23:59:59.999 (local timezone).
 */
export const getMonthRange = (date: Date): DateRange => {
  const start = new Date(date.getFullYear(), date.getMonth(), 1, 0, 0, 0, 0);
  const end = new Date(date.getFullYear(), date.getMonth() + 1, 0, 23, 59, 59, 999);
  return { start, end, startMs: start.getTime(), endMs: end.getTime() };
};

export const getRangeForPeriod = (period: SalesPeriod, anchorDate: Date): DateRange => {
  if (period === 'day') return getDayRange(anchorDate);
  if (period === 'week') return getWeekRange(anchorDate);
  return getMonthRange(anchorDate);
};

export const isOrderInRange = (order: OrderRecord, range: DateRange): boolean => {
  if (order.status !== 'COMPLETED') return false;
  const date = parseOrderDate(order);
  if (!date) return false;
  const ms = date.getTime();
  return ms >= range.startMs && ms <= range.endMs;
};

export const filterOrdersInRange = (orders: OrderRecord[], range: DateRange): OrderRecord[] =>
  orders.filter(order => isOrderInRange(order, range));

export const computeRevenueStats = (orders: OrderRecord[]): RevenueStats => {
  const completed = orders.filter(order => order.status === 'COMPLETED');
  const orderCount = completed.length;
  const totalRevenue = completed.reduce((sum, order) => {
    const val = Number(order.wave_total);
    return sum + (Number.isFinite(val) ? val : 0);
  }, 0);
  const averageOrderValue = orderCount > 0 ? Math.round((totalRevenue / orderCount) * 100) / 100 : 0;

  return {
    totalRevenue,
    orderCount,
    averageOrderValue,
  };
};

export const aggregateTopItems = (orders: OrderRecord[]): TopSellingItem[] => {
  const itemMap = new Map<string, TopSellingItem>();

  for (const order of orders) {
    if (order.status !== 'COMPLETED') continue;
    const parsedItems = parseOrderItems(order.items_json);

    for (const food of parsedItems) {
      const rawName = typeof food?.name === 'string' ? food.name.trim() : '';
      if (!rawName) continue;

      const qty = Number(food?.qty);
      if (!Number.isFinite(qty) || qty <= 0) continue;

      const key = rawName.toLowerCase();
      const existing = itemMap.get(key) ?? {
        key,
        name: rawName,
        qty: 0,
        revenue: 0,
        hasRevenue: false,
        portions: {},
      };

      existing.qty += qty;

      const rawPrice: unknown = food?.price;
      const hasValidPrice =
        rawPrice !== undefined &&
        rawPrice !== null &&
        (typeof rawPrice === 'number' || (typeof rawPrice === 'string' && rawPrice.trim() !== ''));
      if (hasValidPrice) {
        const price = Number(rawPrice);
        if (Number.isFinite(price) && price >= 0) {
          existing.revenue += price * qty;
          existing.hasRevenue = true;
        }
      }

      const portion = typeof food?.portion === 'string' ? food.portion.trim() : '';
      if (portion) {
        existing.portions[portion] = (existing.portions[portion] ?? 0) + qty;
      }

      itemMap.set(key, existing);
    }
  }

  return Array.from(itemMap.values()).sort((a, b) => {
    if (b.qty !== a.qty) return b.qty - a.qty;
    if (b.revenue !== a.revenue) return b.revenue - a.revenue;
    return a.name.localeCompare(b.name);
  });
};

export const buildDailyBreakdown = (orders: OrderRecord[], range: DateRange): DailyBreakdownRow[] => {
  const bucketMap = new Map<string, { orderCount: number; revenue: number }>();

  for (const order of orders) {
    if (!isOrderInRange(order, range)) continue;
    const date = parseOrderDate(order);
    if (!date) continue;
    const key = getDayKey(date);
    const existing = bucketMap.get(key) ?? { orderCount: 0, revenue: 0 };
    existing.orderCount += 1;
    const total = Number(order.wave_total);
    existing.revenue += Number.isFinite(total) ? total : 0;
    bucketMap.set(key, existing);
  }

  const rows: DailyBreakdownRow[] = [];
  const cursor = new Date(range.start.getFullYear(), range.start.getMonth(), range.start.getDate(), 0, 0, 0, 0);
  const endDay = new Date(range.end.getFullYear(), range.end.getMonth(), range.end.getDate(), 0, 0, 0, 0);

  while (cursor.getTime() <= endDay.getTime()) {
    const dayKey = getDayKey(cursor);
    const bucket = bucketMap.get(dayKey) ?? { orderCount: 0, revenue: 0 };
    rows.push({
      dayKey,
      dateLabel: formatDateLabel(cursor),
      orderCount: bucket.orderCount,
      revenue: bucket.revenue,
    });
    cursor.setDate(cursor.getDate() + 1);
  }

  return rows;
};

export const formatDateLabel = (date: Date): string =>
  `${date.getDate()} ${SHORT_MONTHS[date.getMonth()]} ${date.getFullYear()}`;

export const formatShortDateLabel = (date: Date): string =>
  `${date.getDate()} ${SHORT_MONTHS[date.getMonth()]}`;

export const formatWeekdayDateLabel = (date: Date): string =>
  `${SHORT_WEEKDAYS[date.getDay()]}, ${date.getDate()} ${SHORT_MONTHS[date.getMonth()]}`;

export const formatMonthLabel = (date: Date): string =>
  `${FULL_MONTHS[date.getMonth()]} ${date.getFullYear()}`;

export const formatRangeLabel = (period: SalesPeriod, range: DateRange): string => {
  if (period === 'day') return formatDateLabel(range.start);
  if (period === 'month') return formatMonthLabel(range.start);

  const sameYear = range.start.getFullYear() === range.end.getFullYear();
  if (sameYear) {
    return `${formatShortDateLabel(range.start)} – ${formatDateLabel(range.end)}`;
  }
  return `${formatDateLabel(range.start)} – ${formatDateLabel(range.end)}`;
};

export const formatOrderTime = (date: Date | null, includeDate = false): string | null => {
  if (!date) return null;
  try {
    if (includeDate) {
      return date.toLocaleString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
    }
    return date.toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return includeDate ? date.toISOString() : date.toTimeString().slice(0, 5);
  }
};

export const formatPortionBreakdown = (portions: Record<string, number>): string => {
  const entries = Object.entries(portions);
  if (entries.length === 0) return '';
  return entries.map(([variant, count]) => `${variant}: ${count}`).join(' · ');
};

export const formatOrderItemsSummary = (items: OrderItem[]): string => {
  if (!items.length) return '';
  return items
    .map(food => {
      const qty = Number(food?.qty) || 0;
      const name = typeof food?.name === 'string' && food.name.trim() ? food.name.trim() : 'Unnamed item';
      const meta: string[] = [];
      if (food?.portion && typeof food.portion === 'string' && food.portion.trim()) {
        meta.push(food.portion.trim());
      }
      if (food?.orderType && typeof food.orderType === 'string' && food.orderType.trim()) {
        meta.push(food.orderType === 'parcel' ? 'Parcel' : food.orderType === 'dine-in' ? 'Dine-in' : food.orderType);
      }
      const suffix = meta.length > 0 ? ` (${meta.join(', ')})` : '';
      return `${qty}x ${name}${suffix}`;
    })
    .join(', ');
};

export const formatCurrency = (amount: number): string => {
  const safe = Number.isFinite(amount) ? amount : 0;
  return Number.isInteger(safe) ? `₹${safe}` : `₹${safe.toFixed(2)}`;
};

/**
 * Formats a sequential bill number as `#001` (zero-padded to 3 digits up to 999, then `#1000`).
 * Returns empty string if missing or invalid.
 */
export const formatBillNumber = (num?: number | null): string => {
  if (num === null || num === undefined) return '';
  const parsed = Number(num);
  if (!Number.isFinite(parsed) || parsed <= 0) return '';
  const intVal = Math.floor(parsed);
  return intVal < 1000 ? `#${String(intVal).padStart(3, '0')}` : `#${intVal}`;
};

const getItemLineRevenue = (food: OrderItem, qty: number): { valid: boolean; value: number } => {
  const rawPrice: unknown = food?.price;
  const hasValidPrice =
    rawPrice !== undefined &&
    rawPrice !== null &&
    (typeof rawPrice === 'number' || (typeof rawPrice === 'string' && rawPrice.trim() !== ''));
  if (!hasValidPrice) return { valid: false, value: 0 };
  const price = Number(rawPrice);
  if (!Number.isFinite(price) || price < 0) return { valid: false, value: 0 };
  return { valid: true, value: price * qty };
};

/**
 * Day-by-day breakdown for a single normalized dish key (`name.trim().toLowerCase()`)
 * across the provided completed orders, sorted chronologically.
 */
export const buildItemDayBreakdown = (
  orders: OrderRecord[],
  itemKey: string
): ItemDayBreakdown[] => {
  const targetKey = itemKey.trim().toLowerCase();
  if (!targetKey) return [];

  const buckets = new Map<string, ItemDayBreakdown>();

  for (const order of orders) {
    if (order.status !== 'COMPLETED') continue;
    const orderDate = parseOrderDate(order);
    if (!orderDate) continue;

    const items = parseOrderItems(order.items_json);
    let orderQty = 0;
    let orderRev = 0;
    let orderHasRev = false;

    for (const food of items) {
      const name = typeof food?.name === 'string' ? food.name.trim().toLowerCase() : '';
      if (name !== targetKey) continue;
      const qty = Number(food?.qty);
      if (!Number.isFinite(qty) || qty <= 0) continue;

      orderQty += qty;
      const rev = getItemLineRevenue(food, qty);
      if (rev.valid) {
        orderRev += rev.value;
        orderHasRev = true;
      }
    }

    if (orderQty <= 0) continue;

    const dayKey = getDayKey(orderDate);
    const existing = buckets.get(dayKey) ?? {
      dayKey,
      dateLabel: formatWeekdayDateLabel(orderDate),
      qty: 0,
      revenue: 0,
      hasRevenue: false,
    };

    existing.qty += orderQty;
    if (orderHasRev) {
      existing.revenue += orderRev;
      existing.hasRevenue = true;
    }
    buckets.set(dayKey, existing);
  }

  return Array.from(buckets.values()).sort((a, b) => a.dayKey.localeCompare(b.dayKey));
};

/**
 * Order/bill-level breakdown for a single normalized dish key (`name.trim().toLowerCase()`)
 * across the provided completed orders, sorted newest-first.
 */
export const buildItemOrderBreakdown = (
  orders: OrderRecord[],
  itemKey: string
): ItemOrderBreakdown[] => {
  const targetKey = itemKey.trim().toLowerCase();
  if (!targetKey) return [];

  const rows: { timeMs: number; row: ItemOrderBreakdown }[] = [];

  for (const order of orders) {
    if (order.status !== 'COMPLETED') continue;
    const items = parseOrderItems(order.items_json);

    let orderQty = 0;
    let orderRev = 0;
    let orderHasRev = false;
    const portions: Record<string, number> = {};

    for (const food of items) {
      const name = typeof food?.name === 'string' ? food.name.trim().toLowerCase() : '';
      if (name !== targetKey) continue;
      const qty = Number(food?.qty);
      if (!Number.isFinite(qty) || qty <= 0) continue;

      orderQty += qty;
      const rev = getItemLineRevenue(food, qty);
      if (rev.valid) {
        orderRev += rev.value;
        orderHasRev = true;
      }

      const portion = typeof food?.portion === 'string' ? food.portion.trim() : '';
      if (portion) {
        portions[portion] = (portions[portion] ?? 0) + qty;
      }
    }

    if (orderQty <= 0) continue;

    const orderDate = parseOrderDate(order);
    const shortId = order.id ? `#${order.id.slice(-6).toUpperCase()}` : 'Order';

    rows.push({
      timeMs: orderDate ? orderDate.getTime() : 0,
      row: {
        orderId: order.id,
        billLabel: formatBillNumber(order.bill_number),
        shortOrderId: shortId,
        timeLabel: formatOrderTime(orderDate, false) ?? 'Time N/A',
        tableId: order.table_id || 'Table',
        qty: orderQty,
        revenue: orderRev,
        hasRevenue: orderHasRev,
        portions,
      },
    });
  }

  return rows.sort((a, b) => b.timeMs - a.timeMs).map(entry => entry.row);
};
