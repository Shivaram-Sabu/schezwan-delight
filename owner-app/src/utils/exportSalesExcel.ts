import { Platform } from 'react-native';
import * as XLSX from 'xlsx';
import {
  aggregateTopItems,
  buildDailyBreakdown,
  computeRevenueStats,
  DateRange,
  formatDateLabel,
  formatOrderItemsSummary,
  formatOrderTime,
  formatPortionBreakdown,
  formatRangeLabel,
  getDayKey,
  getMonthKey,
  OrderRecord,
  parseOrderDate,
  parseOrderItems,
  SalesPeriod,
} from './salesUtils';

const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const XLSX_UTI = 'org.openxmlformats.spreadsheetml.sheet';

export interface ExportSalesParams {
  period: SalesPeriod;
  range: DateRange;
  orders: OrderRecord[];
}

const getReportFilename = (period: SalesPeriod, range: DateRange): string => {
  if (period === 'day') {
    return `SchezwanDelight_Sales_${getDayKey(range.start)}.xlsx`;
  }
  if (period === 'week') {
    return `SchezwanDelight_Sales_Week_${getDayKey(range.start)}_to_${getDayKey(range.end)}.xlsx`;
  }
  return `SchezwanDelight_Sales_${getMonthKey(range.start)}.xlsx`;
};

const getReportTypeLabel = (period: SalesPeriod): string => {
  if (period === 'day') return 'Day';
  if (period === 'week') return 'Week';
  return 'Month';
};

const buildWorkbook = ({ period, range, orders }: ExportSalesParams): XLSX.WorkBook => {
  const wb = XLSX.utils.book_new();
  const stats = computeRevenueStats(orders);
  const topItems = aggregateTopItems(orders);
  const exportedAt = new Date().toLocaleString();

  // 1. Summary Sheet
  const summaryRows = [
    { Metric: 'Report Type', Value: getReportTypeLabel(period) },
    { Metric: 'Date Range', Value: formatRangeLabel(period, range) },
    { Metric: 'Total Completed Orders', Value: Number(stats.orderCount) },
    { Metric: 'Total Revenue', Value: Number(stats.totalRevenue) },
    { Metric: 'Average Order Value', Value: Number(stats.averageOrderValue) },
    { Metric: 'Exported At', Value: exportedAt },
  ];
  const summarySheet = XLSX.utils.json_to_sheet(summaryRows);
  summarySheet['!cols'] = [{ wch: 26 }, { wch: 30 }];
  XLSX.utils.book_append_sheet(wb, summarySheet, 'Summary');

  // 2. Orders Sheet
  const sortedOrders = [...orders].sort((a, b) => {
    const timeA = parseOrderDate(a)?.getTime() ?? 0;
    const timeB = parseOrderDate(b)?.getTime() ?? 0;
    return timeA - timeB;
  });

  const orderRows = sortedOrders.map(order => {
    const date = parseOrderDate(order);
    const items = parseOrderItems(order.items_json);
    const rawTotal = Number(order.wave_total);
    const rawBillNo = Number(order.bill_number);
    const billNoCell: number | string =
      order.bill_number !== null &&
      order.bill_number !== undefined &&
      Number.isFinite(rawBillNo) &&
      rawBillNo > 0
        ? Math.floor(rawBillNo)
        : '';

    return {
      Date: date ? formatDateLabel(date) : '',
      Time: date ? formatOrderTime(date, false) ?? '' : '',
      'Bill No': billNoCell,
      'Order ID': order.id,
      Table: order.table_id || '',
      Status: order.status || '',
      'Items Summary': formatOrderItemsSummary(items),
      'Special Instructions': order.notes?.trim() || '',
      'Reception Notes': order.wok_notes?.trim() || '',
      Total: Number.isFinite(rawTotal) ? rawTotal : 0,
    };
  });

  const ordersSheet = XLSX.utils.json_to_sheet(orderRows);
  ordersSheet['!cols'] = [
    { wch: 15 }, // Date
    { wch: 11 }, // Time
    { wch: 10 }, // Bill No
    { wch: 24 }, // Order ID
    { wch: 14 }, // Table
    { wch: 12 }, // Status
    { wch: 48 }, // Items Summary
    { wch: 28 }, // Special Instructions
    { wch: 24 }, // Reception Notes
    { wch: 12 }, // Total
  ];
  XLSX.utils.book_append_sheet(wb, ordersSheet, 'Orders');

  // 3. Item Sales Sheet
  const itemRows = topItems.map((entry, index) => ({
    Rank: index + 1,
    'Dish Name': entry.name,
    'Portion Breakdown': formatPortionBreakdown(entry.portions),
    'Qty Sold': Number(entry.qty),
    Revenue: entry.hasRevenue ? Number(entry.revenue) : '',
  }));

  const itemSheet = XLSX.utils.json_to_sheet(itemRows);
  itemSheet['!cols'] = [
    { wch: 8 },  // Rank
    { wch: 30 }, // Dish Name
    { wch: 22 }, // Portion Breakdown
    { wch: 12 }, // Qty Sold
    { wch: 14 }, // Revenue
  ];
  XLSX.utils.book_append_sheet(wb, itemSheet, 'Item Sales');

  // 4. Daily Breakdown Sheet (Week & Month only)
  if (period === 'week' || period === 'month') {
    const breakdownRows = buildDailyBreakdown(orders, range).map(row => ({
      Date: row.dateLabel,
      'Completed Orders': Number(row.orderCount),
      Revenue: Number(row.revenue),
    }));

    const breakdownSheet = XLSX.utils.json_to_sheet(breakdownRows);
    breakdownSheet['!cols'] = [
      { wch: 16 }, // Date
      { wch: 18 }, // Completed Orders
      { wch: 14 }, // Revenue
    ];
    XLSX.utils.book_append_sheet(wb, breakdownSheet, 'Daily Breakdown');
  }

  return wb;
};

/**
 * Generates and downloads/shares a multi-sheet .xlsx sales report.
 * Returns the generated filename on success.
 */
export const exportSalesExcel = async (params: ExportSalesParams): Promise<string> => {
  const filename = getReportFilename(params.period, params.range);
  const workbook = buildWorkbook(params);

  if (Platform.OS === 'web') {
    const buffer = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    const blob = new Blob([buffer], { type: XLSX_MIME_TYPE });
    const url = URL.createObjectURL(blob);

    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);

    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return filename;
  }

  // Native (Android / iOS) — required lazily so web bundles never pull native modules
  const FileSystem = require('expo-file-system') as typeof import('expo-file-system');
  const Sharing = require('expo-sharing') as typeof import('expo-sharing');

  if (!FileSystem.cacheDirectory) {
    throw new Error('Cache directory is unavailable on this device.');
  }

  const base64Data = XLSX.write(workbook, { type: 'base64', bookType: 'xlsx' }) as string;
  const fileUri = `${FileSystem.cacheDirectory}${filename}`;

  await FileSystem.writeAsStringAsync(fileUri, base64Data, {
    encoding: FileSystem.EncodingType.Base64,
  });

  const canShare = await Sharing.isAvailableAsync();
  if (!canShare) {
    throw new Error('Sharing is not available on this device.');
  }

  await Sharing.shareAsync(fileUri, {
    mimeType: XLSX_MIME_TYPE,
    dialogTitle: `Export ${filename}`,
    UTI: XLSX_UTI,
  });

  return filename;
};
