import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { useRouter } from 'expo-router';
import { db } from '../../firebaseConfig';
import {
  aggregateTopItems,
  buildItemDayBreakdown,
  buildItemOrderBreakdown,
  computeRevenueStats,
  filterOrdersInRange,
  formatBillNumber,
  formatCurrency,
  formatMonthLabel,
  formatOrderTime,
  formatPortionBreakdown,
  formatRangeLabel,
  getDayKey,
  getMonthKey,
  getRangeForPeriod,
  getWeekRange,
  OrderRecord,
  parseOrderDate,
  parseOrderItems,
  SalesPeriod,
  SHORT_MONTHS,
} from '../utils/salesUtils';
import { exportSalesExcel } from '../utils/exportSalesExcel';
import { printBill, printKot } from '../utils/thermalPrinter';

type ItemSortMode = 'qty' | 'revenue' | 'name';

const PERIOD_OPTIONS: { key: SalesPeriod; label: string }[] = [
  { key: 'day', label: 'Day' },
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
];

const SORT_OPTIONS: { key: ItemSortMode; label: string }[] = [
  { key: 'qty', label: 'Qty' },
  { key: 'revenue', label: 'Revenue' },
  { key: 'name', label: 'A–Z' },
];

const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

interface CalendarCell {
  date: Date | null;
  dayKey: string | null;
  dayNum: number | null;
}

const buildCalendarCells = (monthDate: Date): CalendarCell[] => {
  const year = monthDate.getFullYear();
  const month = monthDate.getMonth();
  const firstDay = new Date(year, month, 1);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  // Convert JS Sun=0..Sat=6 to Mon=0..Sun=6
  const leadingBlanks = (firstDay.getDay() + 6) % 7;

  const cells: CalendarCell[] = [];
  for (let i = 0; i < leadingBlanks; i++) {
    cells.push({ date: null, dayKey: null, dayNum: null });
  }
  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(year, month, day, 12, 0, 0, 0);
    cells.push({ date: d, dayKey: getDayKey(d), dayNum: day });
  }
  while (cells.length % 7 !== 0) {
    cells.push({ date: null, dayKey: null, dayNum: null });
  }
  return cells;
};

export default function SalesHistory() {
  const [completedOrders, setCompletedOrders] = useState<OrderRecord[]>([]);
  const [selectedPeriod, setSelectedPeriod] = useState<SalesPeriod>('day');
  const [anchorDate, setAnchorDate] = useState<Date>(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);
  });
  const [expandedOrders, setExpandedOrders] = useState<Record<string, boolean>>({});
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>({});
  const [itemSearch, setItemSearch] = useState('');
  const [itemSort, setItemSort] = useState<ItemSortMode>('qty');
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState<Date>(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1, 12, 0, 0, 0);
  });
  const [pickerYear, setPickerYear] = useState<number>(() => new Date().getFullYear());
  const [isExporting, setIsExporting] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [printingKey, setPrintingKey] = useState<string | null>(null);
  const [printFeedback, setPrintFeedback] = useState<Record<string, { type: 'success' | 'warning' | 'error'; message: string }>>({});

  const router = useRouter();

  useEffect(() => {
    const q = query(collection(db, 'orders'), where('status', '==', 'COMPLETED'));

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const orders = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
      })) as OrderRecord[];

      orders.sort((a, b) => {
        const timeA = parseOrderDate(a)?.getTime() ?? 0;
        const timeB = parseOrderDate(b)?.getTime() ?? 0;
        return timeB - timeA;
      });

      setCompletedOrders(orders);
    });

    return () => unsubscribe();
  }, []);

  // Auto-clear export feedback after a few seconds
  useEffect(() => {
    if (!exportFeedback) return;
    const timer = setTimeout(() => setExportFeedback(null), 4000);
    return () => clearTimeout(timer);
  }, [exportFeedback]);

  const orderDaysSet = useMemo(() => {
    const set = new Set<string>();
    for (const order of completedOrders) {
      const d = parseOrderDate(order);
      if (d) set.add(getDayKey(d));
    }
    return set;
  }, [completedOrders]);

  const orderMonthsSet = useMemo(() => {
    const set = new Set<string>();
    for (const order of completedOrders) {
      const d = parseOrderDate(order);
      if (d) set.add(getMonthKey(d));
    }
    return set;
  }, [completedOrders]);

  const activeRange = useMemo(
    () => getRangeForPeriod(selectedPeriod, anchorDate),
    [selectedPeriod, anchorDate]
  );

  const filteredOrders = useMemo(
    () => filterOrdersInRange(completedOrders, activeRange),
    [completedOrders, activeRange]
  );

  const stats = useMemo(
    () => computeRevenueStats(filteredOrders),
    [filteredOrders]
  );

  const allItems = useMemo(
    () => aggregateTopItems(filteredOrders),
    [filteredOrders]
  );

  const topItems = useMemo(() => allItems.slice(0, 3), [allItems]);

  const totalUnitsSold = useMemo(
    () => allItems.reduce((sum, item) => sum + item.qty, 0),
    [allItems]
  );

  const visibleItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    const matched = q ? allItems.filter(item => item.name.toLowerCase().includes(q)) : allItems;

    const sorted = [...matched];
    sorted.sort((a, b) => {
      if (itemSort === 'revenue') {
        if (b.revenue !== a.revenue) return b.revenue - a.revenue;
        if (b.qty !== a.qty) return b.qty - a.qty;
        return a.name.localeCompare(b.name);
      }
      if (itemSort === 'name') {
        return a.name.localeCompare(b.name);
      }
      // Default: qty descending, then revenue descending, then name ascending
      if (b.qty !== a.qty) return b.qty - a.qty;
      if (b.revenue !== a.revenue) return b.revenue - a.revenue;
      return a.name.localeCompare(b.name);
    });
    return sorted;
  }, [allItems, itemSearch, itemSort]);

  const rangeLabel = useMemo(
    () => formatRangeLabel(selectedPeriod, activeRange),
    [selectedPeriod, activeRange]
  );

  const todayKey = getDayKey(new Date());
  const currentMonthKey = getMonthKey(new Date());
  const selectedDayKey = getDayKey(anchorDate);
  const selectedMonthKey = getMonthKey(anchorDate);
  const selectedWeekRange = useMemo(() => getWeekRange(anchorDate), [anchorDate]);
  const calendarCells = useMemo(() => buildCalendarCells(calendarMonth), [calendarMonth]);

  const shiftPeriod = (direction: -1 | 1) => {
    setExpandedOrders({});
    setExpandedItems({});
    setExportFeedback(null);
    setAnchorDate(prev => {
      if (selectedPeriod === 'day') {
        return new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + direction, 12, 0, 0, 0);
      }
      if (selectedPeriod === 'week') {
        return new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + direction * 7, 12, 0, 0, 0);
      }
      return new Date(prev.getFullYear(), prev.getMonth() + direction, 1, 12, 0, 0, 0);
    });
  };

  const jumpToToday = () => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);
    setAnchorDate(today);
    setCalendarMonth(new Date(now.getFullYear(), now.getMonth(), 1, 12, 0, 0, 0));
    setPickerYear(now.getFullYear());
    setExpandedOrders({});
    setExpandedItems({});
    setExportFeedback(null);
  };

  const openCalendar = () => {
    setCalendarMonth(new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 1, 12, 0, 0, 0));
    setPickerYear(anchorDate.getFullYear());
    setIsCalendarOpen(true);
  };

  const handleSelectCalendarDate = (date: Date) => {
    setAnchorDate(new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0, 0));
    setExpandedOrders({});
    setExpandedItems({});
    setExportFeedback(null);
    setIsCalendarOpen(false);
  };

  const handleSelectMonth = (year: number, monthIndex: number) => {
    setAnchorDate(new Date(year, monthIndex, 1, 12, 0, 0, 0));
    setExpandedOrders({});
    setExpandedItems({});
    setExportFeedback(null);
    setIsCalendarOpen(false);
  };

  const shiftCalendarMonth = (direction: -1 | 1) => {
    setCalendarMonth(prev => new Date(prev.getFullYear(), prev.getMonth() + direction, 1, 12, 0, 0, 0));
  };

  const toggleOrder = (orderId: string) => {
    setExpandedOrders(prev => ({
      ...prev,
      [orderId]: !prev[orderId],
    }));
  };

  const toggleItem = (itemKey: string) => {
    setExpandedItems(prev => ({
      ...prev,
      [itemKey]: !prev[itemKey],
    }));
  };

  const handleReprint = async (order: OrderRecord, kind: 'kot' | 'bill') => {
    const key = `${order.id}:${kind}`;
    setPrintingKey(key);
    try {
      const result = kind === 'kot' ? await printKot(order) : await printBill(order);
      if (result.ok) {
        if (result.warning) {
          setPrintFeedback(prev => ({
            ...prev,
            [order.id]: {
              type: 'warning',
              message: result.warning!,
            },
          }));
        } else {
          setPrintFeedback(prev => ({
            ...prev,
            [order.id]: {
              type: 'success',
              message:
                result.mode === 'web-print'
                  ? `Opened ${kind.toUpperCase()} print dialog.`
                  : `${kind.toUpperCase()} sent to printer.`,
            },
          }));
        }
      } else {
        setPrintFeedback(prev => ({
          ...prev,
          [order.id]: {
            type: 'error',
            message: result.warning
              ? `${result.error || `Could not print ${kind.toUpperCase()}.`} (${result.warning})`
              : result.error || `Could not print ${kind.toUpperCase()}.`,
          },
        }));
      }
    } finally {
      setPrintingKey(null);
    }
  };

  const handleExport = async () => {
    if (filteredOrders.length === 0 || isExporting) return;
    setIsExporting(true);
    setExportFeedback(null);
    try {
      const filename = await exportSalesExcel({
        period: selectedPeriod,
        range: activeRange,
        orders: filteredOrders,
      });
      setExportFeedback({
        type: 'success',
        message: Platform.OS === 'web'
          ? `Downloaded ${filename}`
          : `Ready to share ${filename}`,
      });
    } catch (error) {
      console.error('Excel export failed:', error);
      setExportFeedback({
        type: 'error',
        message: 'Could not export Excel file. Please try again.',
      });
    } finally {
      setIsExporting(false);
    }
  };

  const maxTopQty = topItems.length > 0 ? topItems[0].qty : 1;
  const isSelectedToday = selectedPeriod === 'day' && selectedDayKey === todayKey;
  const hasExpandedVisibleItem = visibleItems.some(entry => !!expandedItems[entry.key]);

  const renderHeader = () => (
    <View>
      {/* Period Toggle */}
      <View style={styles.segmentedBar}>
        {PERIOD_OPTIONS.map(option => {
          const isActive = selectedPeriod === option.key;
          return (
            <TouchableOpacity
              key={option.key}
              style={[styles.segmentBtn, isActive && styles.segmentBtnActive]}
              onPress={() => {
                setSelectedPeriod(option.key);
                setExpandedOrders({});
                setExpandedItems({});
                setExportFeedback(null);
              }}
              activeOpacity={0.8}
            >
              <Text style={[styles.segmentText, isActive && styles.segmentTextActive]}>
                {option.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Date / Week / Month Selector */}
      <View style={styles.selectorCard}>
        <TouchableOpacity
          style={styles.navArrowBtn}
          onPress={() => shiftPeriod(-1)}
          activeOpacity={0.75}
        >
          <Text style={styles.navArrowText}>◀</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.selectorCenter}
          onPress={openCalendar}
          activeOpacity={0.75}
        >
          <Text style={styles.selectorTitle}>{rangeLabel}</Text>
          <Text style={styles.selectorHint}>
            {selectedPeriod === 'month'
              ? 'Tap to pick month & year'
              : selectedPeriod === 'week'
                ? 'Mon–Sun · Tap to pick week'
                : 'Tap to open calendar'}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.navArrowBtn}
          onPress={() => shiftPeriod(1)}
          activeOpacity={0.75}
        >
          <Text style={styles.navArrowText}>▶</Text>
        </TouchableOpacity>
      </View>

      {selectedPeriod === 'day' && !isSelectedToday ? (
        <TouchableOpacity style={styles.todayPillBtn} onPress={jumpToToday} activeOpacity={0.8}>
          <Text style={styles.todayPillText}>↩ Jump to Today</Text>
        </TouchableOpacity>
      ) : null}

      {/* Download Excel Button */}
      <View style={styles.exportSection}>
        <TouchableOpacity
          style={[
            styles.exportBtn,
            (filteredOrders.length === 0 || isExporting) && styles.exportBtnDisabled,
          ]}
          onPress={handleExport}
          disabled={filteredOrders.length === 0 || isExporting}
          activeOpacity={0.8}
        >
          {isExporting ? (
            <ActivityIndicator size="small" color="#fff" style={{ marginRight: 8 }} />
          ) : (
            <Text style={styles.exportIcon}>📥</Text>
          )}
          <Text style={styles.exportBtnText}>
            {isExporting ? 'Preparing Excel…' : 'Download Excel (.xlsx)'}
          </Text>
        </TouchableOpacity>

        {filteredOrders.length === 0 ? (
          <Text style={styles.exportInlineNote}>
            No completed orders in this period to export.
          </Text>
        ) : null}

        {exportFeedback ? (
          <View
            style={[
              styles.feedbackBox,
              exportFeedback.type === 'error' ? styles.feedbackError : styles.feedbackSuccess,
            ]}
          >
            <Text
              style={[
                styles.feedbackText,
                exportFeedback.type === 'error' ? styles.feedbackErrorText : styles.feedbackSuccessText,
              ]}
            >
              {exportFeedback.type === 'success' ? '✓ ' : '⚠ '}
              {exportFeedback.message}
            </Text>
          </View>
        ) : null}
      </View>

      {/* Summary Cards */}
      <View style={styles.statsRow}>
        <View style={[styles.summaryCard, styles.summaryCardHero]}>
          <Text style={styles.summaryLabelLight}>Revenue</Text>
          <Text style={styles.summaryValueLight}>{formatCurrency(stats.totalRevenue)}</Text>
        </View>
        <View style={styles.summaryCard}>
          <Text style={styles.summaryLabelDark}>Orders</Text>
          <Text style={styles.summaryValueDark}>{stats.orderCount}</Text>
        </View>
        <View style={styles.summaryCard}>
          <Text style={styles.summaryLabelDark}>Avg Order</Text>
          <Text style={styles.summaryValueDark}>{formatCurrency(stats.averageOrderValue)}</Text>
        </View>
      </View>

      {/* Compact Top 3 Selling Items */}
      <View style={styles.topItemsCard}>
        <View style={styles.topItemsHeader}>
          <Text style={styles.topItemsTitle}>🔥 Top 3 Selling Items</Text>
          <Text style={styles.topItemsMeta}>
            {selectedPeriod === 'day' ? 'Day' : selectedPeriod === 'week' ? 'Week' : 'Month'}
          </Text>
        </View>

        {topItems.length > 0 ? (
          <View style={styles.topList}>
            {topItems.map((entry, index) => {
              const barPercent = Math.max(6, Math.round((entry.qty / maxTopQty) * 100));
              const showPortions = Object.keys(entry.portions).length > 1;
              const portionSummary = showPortions ? formatPortionBreakdown(entry.portions) : '';

              return (
                <View key={entry.key} style={[styles.topItemRow, index === topItems.length - 1 && styles.topItemRowLast]}>
                  <View style={styles.topItemMain}>
                    <View style={[styles.rankBadge, index === 0 && styles.rankBadgeFirst]}>
                      <Text style={[styles.rankText, index === 0 && styles.rankTextFirst]}>
                        {index + 1}
                      </Text>
                    </View>
                    <View style={styles.topItemInfo}>
                      <View style={styles.topItemTitleRow}>
                        <Text style={styles.topItemName} numberOfLines={1}>{entry.name}</Text>
                        <Text style={styles.topItemQty}>{entry.qty} sold</Text>
                      </View>
                      {(portionSummary || entry.hasRevenue) ? (
                        <View style={styles.topItemSubRow}>
                          <Text style={styles.topItemSubText} numberOfLines={1}>{portionSummary}</Text>
                          {entry.hasRevenue ? (
                            <Text style={styles.topItemRevenue}>{formatCurrency(entry.revenue)}</Text>
                          ) : null}
                        </View>
                      ) : null}
                      <View style={styles.barTrack}>
                        <View style={[styles.barFill, index === 0 && styles.barFillFirst, { width: `${barPercent}%` }]} />
                      </View>
                    </View>
                  </View>
                </View>
              );
            })}
          </View>
        ) : (
          <Text style={styles.topEmptyText}>No item sales recorded in this period.</Text>
        )}
      </View>

      {/* Dedicated Item-Wise Sales Lookup */}
      <View style={styles.itemSalesCard}>
        <View style={styles.itemSalesHeader}>
          <Text style={styles.topItemsTitle}>📋 Item-Wise Sales</Text>
          <Text style={styles.itemSalesSummary}>
            {allItems.length} {allItems.length === 1 ? 'item' : 'items'} · {totalUnitsSold} {totalUnitsSold === 1 ? 'unit' : 'units'} sold
          </Text>
        </View>

        <View style={styles.itemSearchRow}>
          <Text style={styles.itemSearchIcon}>🔍</Text>
          <TextInput
            style={styles.itemSearchInput}
            placeholder="Search dish name..."
            placeholderTextColor="#94a3b8"
            value={itemSearch}
            onChangeText={setItemSearch}
            autoCorrect={false}
          />
          {itemSearch.length > 0 ? (
            <TouchableOpacity
              style={styles.itemSearchClearBtn}
              onPress={() => setItemSearch('')}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={styles.itemSearchClearText}>×</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        <View style={styles.itemSortBar}>
          <Text style={styles.itemSortLabel}>Sort:</Text>
          {SORT_OPTIONS.map(option => {
            const isActive = itemSort === option.key;
            return (
              <TouchableOpacity
                key={option.key}
                style={[styles.sortChip, isActive && styles.sortChipActive]}
                onPress={() => setItemSort(option.key)}
                activeOpacity={0.8}
              >
                <Text style={[styles.sortChipText, isActive && styles.sortChipTextActive]}>
                  {option.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {allItems.length === 0 ? (
          <View style={styles.itemSalesEmpty}>
            <Text style={styles.itemSalesEmptyText}>
              No completed orders in this {selectedPeriod} yet.
            </Text>
          </View>
        ) : visibleItems.length === 0 ? (
          <View style={styles.itemSalesEmpty}>
            <Text style={styles.itemSalesEmptyText}>
              No dishes match &quot;{itemSearch.trim()}&quot;.
            </Text>
          </View>
        ) : (
          <>
            <ScrollView
              style={[
                styles.itemSalesList,
                { maxHeight: hasExpandedVisibleItem ? 320 : 188 },
                visibleItems.length > 3 && styles.itemSalesListOverflow,
              ]}
              contentContainerStyle={visibleItems.length > 3 ? styles.itemSalesScrollContent : undefined}
              nestedScrollEnabled={true}
              showsVerticalScrollIndicator={true}
              persistentScrollbar={true}
              keyboardShouldPersistTaps="handled"
            >
              {visibleItems.map((entry, idx) => {
              const isExpanded = !!expandedItems[entry.key];
              const portionSummary = formatPortionBreakdown(entry.portions);
              const isLast = idx === visibleItems.length - 1;

              const dayBreakdown =
                isExpanded && selectedPeriod !== 'day'
                  ? buildItemDayBreakdown(filteredOrders, entry.key)
                  : [];
              const orderBreakdown =
                isExpanded && selectedPeriod === 'day'
                  ? buildItemOrderBreakdown(filteredOrders, entry.key)
                  : [];

              return (
                <View key={entry.key} style={[styles.itemRowWrap, isLast && styles.itemRowWrapLast]}>
                  <TouchableOpacity
                    style={styles.itemRowPressable}
                    onPress={() => toggleItem(entry.key)}
                    activeOpacity={0.75}
                  >
                    <View style={{ flex: 1, paddingRight: 8 }}>
                      <Text style={styles.itemRowName}>{entry.name}</Text>
                      {(portionSummary || entry.hasRevenue) ? (
                        <View style={styles.itemRowMeta}>
                          {portionSummary ? (
                            <Text style={styles.itemRowPortion}>{portionSummary}</Text>
                          ) : null}
                          {entry.hasRevenue ? (
                            <Text style={styles.itemRowRevenue}>{formatCurrency(entry.revenue)}</Text>
                          ) : null}
                        </View>
                      ) : null}
                    </View>

                    <View style={styles.itemRowRight}>
                      <View style={styles.itemQtyBadge}>
                        <Text style={styles.itemQtyBadgeText}>{entry.qty} sold</Text>
                      </View>
                      <Text style={styles.itemChevron}>{isExpanded ? '▾' : '▸'}</Text>
                    </View>
                  </TouchableOpacity>

                  {isExpanded ? (
                    <View style={styles.itemBreakdownBox}>
                      {selectedPeriod === 'day' ? (
                        orderBreakdown.length > 0 ? (
                          orderBreakdown.map(ord => {
                            const ordPortions = formatPortionBreakdown(ord.portions);
                            return (
                              <View key={ord.orderId} style={styles.breakdownLine}>
                                <View style={{ flex: 1, paddingRight: 8 }}>
                                  <Text style={styles.breakdownPrimary}>
                                    {ord.billLabel ? `Bill ${ord.billLabel}` : ord.shortOrderId} · {ord.tableId}
                                  </Text>
                                  <Text style={styles.breakdownSecondary}>
                                    {ord.timeLabel}
                                    {ordPortions ? ` · ${ordPortions}` : ''}
                                  </Text>
                                </View>
                                <Text style={styles.breakdownValue}>
                                  {ord.qty} sold{ord.hasRevenue ? ` · ${formatCurrency(ord.revenue)}` : ''}
                                </Text>
                              </View>
                            );
                          })
                        ) : (
                          <Text style={styles.breakdownEmpty}>No matching bills found.</Text>
                        )
                      ) : dayBreakdown.length > 0 ? (
                        dayBreakdown.map(dayRow => (
                          <View key={dayRow.dayKey} style={styles.breakdownLine}>
                            <Text style={styles.breakdownPrimary}>{dayRow.dateLabel}</Text>
                            <Text style={styles.breakdownValue}>
                              {dayRow.qty} sold{dayRow.hasRevenue ? ` · ${formatCurrency(dayRow.revenue)}` : ''}
                            </Text>
                          </View>
                        ))
                      ) : (
                        <Text style={styles.breakdownEmpty}>No daily records found.</Text>
                      )}
                    </View>
                  ) : null}
                </View>
              );
            })}
            </ScrollView>

            {visibleItems.length > 3 ? (
              <Text style={styles.itemScrollCue}>
                Showing 3 at a time · Scroll for all {visibleItems.length} items
              </Text>
            ) : null}
          </>
        )}
      </View>

      <View style={styles.ordersHeaderRow}>
        <Text style={styles.subHeader}>Orders</Text>
        <Text style={styles.ordersCountBadge}>
          {filteredOrders.length} {filteredOrders.length === 1 ? 'order' : 'orders'}
        </Text>
      </View>
    </View>
  );

  const renderOrder = ({ item }: { item: OrderRecord }) => {
    const isExpanded = !!expandedOrders[item.id];
    const parsedItems = isExpanded ? parseOrderItems(item.items_json) : [];
    const orderDate = parseOrderDate(item);
    const includeDateInTime = selectedPeriod !== 'day';
    const formattedTime = isExpanded ? formatOrderTime(orderDate, includeDateInTime) : null;
    const customerNote = item.notes?.trim() || '';
    const wokNote = item.wok_notes?.trim() || '';
    const showWokNote = !!wokNote && wokNote !== customerNote;
    const billLabel = formatBillNumber(item.bill_number);

    return (
      <View style={styles.orderCard}>
        <TouchableOpacity
          style={styles.orderHeaderPressable}
          onPress={() => toggleOrder(item.id)}
          activeOpacity={0.75}
        >
          <View style={styles.orderCardLeft}>
            <Text style={styles.receiptIcon}>🧾</Text>
            <View style={{ flex: 1 }}>
              <View style={styles.tableRowInline}>
                <Text style={styles.tableText}>{item.table_id}</Text>
                {billLabel ? (
                  <Text style={styles.billNoBadge}>{billLabel}</Text>
                ) : null}
              </View>
              {orderDate ? (
                <Text style={styles.orderCompactTime}>
                  {formatOrderTime(orderDate, includeDateInTime)}
                </Text>
              ) : null}
            </View>
          </View>
          <View style={styles.orderCardRight}>
            <Text style={styles.revenueText}>+ {formatCurrency(item.wave_total)}</Text>
            <Text style={styles.chevron}>{isExpanded ? '▾' : '▸'}</Text>
          </View>
        </TouchableOpacity>

        {isExpanded ? (
          <View style={styles.expandedPanel}>
            <View style={styles.expandedMetaRow}>
              <Text style={styles.expandedMetaText}>
                {formattedTime ? `🕒 ${formattedTime}` : '🕒 Time unavailable'}
                {billLabel ? `  ·  Bill ${billLabel}` : ''}
              </Text>
              <Text style={styles.expandedMetaTotal}>Total: {formatCurrency(item.wave_total)}</Text>
            </View>

            {parsedItems.length > 0 ? (
              <View style={styles.expandedItemsList}>
                {parsedItems.map((food, index) => {
                  const qty = Number(food?.qty) || 0;
                  const name = typeof food?.name === 'string' && food.name.trim() ? food.name.trim() : 'Unnamed item';
                  const hasPrice =
                    food?.price !== undefined &&
                    food?.price !== null &&
                    Number.isFinite(Number(food.price)) &&
                    String(food.price).trim() !== '';
                  const lineTotal = hasPrice ? Number(food.price) * (qty || 1) : null;
                  const orderTypeLabel =
                    food?.orderType === 'parcel'
                      ? '🎒 Parcel'
                      : food?.orderType === 'dine-in'
                        ? '🍽️ Dine-in'
                        : food?.orderType || '';

                  return (
                    <View key={`${item.id}-item-${index}`} style={styles.expandedItemRow}>
                      <View style={styles.expandedItemLeft}>
                        <Text style={styles.expandedItemName}>
                          <Text style={styles.expandedItemQty}>{qty}x </Text>
                          {name}
                        </Text>
                        {(food?.portion || orderTypeLabel) ? (
                          <View style={styles.expandedBadges}>
                            {food?.portion ? (
                              <Text style={styles.portionBadge}>{food.portion}</Text>
                            ) : null}
                            {orderTypeLabel ? (
                              <Text style={[
                                styles.typeBadge,
                                food?.orderType === 'parcel' && styles.parcelBadge,
                              ]}>
                                {orderTypeLabel}
                              </Text>
                            ) : null}
                          </View>
                        ) : null}
                      </View>
                      {lineTotal !== null ? (
                        <Text style={styles.expandedItemPrice}>{formatCurrency(lineTotal)}</Text>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            ) : (
              <Text style={styles.expandedEmptyItems}>No item details available.</Text>
            )}

            {customerNote ? (
              <View style={styles.expandedNoteBox}>
                <Text style={styles.expandedNoteLabel}>📝 Notes</Text>
                <Text style={styles.expandedNoteText}>{customerNote}</Text>
              </View>
            ) : null}

            {showWokNote ? (
              <View style={styles.expandedWokNoteBox}>
                <Text style={styles.expandedWokNoteLabel}>🍳 Kitchen Note</Text>
                <Text style={styles.expandedNoteText}>{wokNote}</Text>
              </View>
            ) : null}

            <View style={styles.reprintRow}>
              <TouchableOpacity
                style={[styles.reprintBtn, printingKey === `${item.id}:kot` && styles.reprintBtnDisabled]}
                onPress={() => handleReprint(item, 'kot')}
                disabled={printingKey === `${item.id}:kot`}
                activeOpacity={0.8}
              >
                {printingKey === `${item.id}:kot` ? (
                  <ActivityIndicator size="small" color="#1A0E00" />
                ) : (
                  <Text style={styles.reprintBtnText}>🖨 KOT</Text>
                )}
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.reprintBtn, styles.reprintBillBtn, printingKey === `${item.id}:bill` && styles.reprintBtnDisabled]}
                onPress={() => handleReprint(item, 'bill')}
                disabled={printingKey === `${item.id}:bill`}
                activeOpacity={0.8}
              >
                {printingKey === `${item.id}:bill` ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <Text style={styles.reprintBillBtnText}>🧾 Bill</Text>
                )}
              </TouchableOpacity>
            </View>

            {printFeedback[item.id] ? (
              <Text
                style={[
                  styles.printFeedbackText,
                  printFeedback[item.id].type === 'error'
                    ? styles.printFeedbackError
                    : printFeedback[item.id].type === 'warning'
                      ? styles.printFeedbackWarning
                      : styles.printFeedbackSuccess,
                ]}
              >
                {printFeedback[item.id].type === 'success' ? '✓ ' : '⚠ '}
                {printFeedback[item.id].message}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="dark" />

      <View style={styles.headerRow}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
          <Text style={styles.backBtnText}>← Back</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Sales History</Text>
      </View>

      <View style={styles.content}>
        <FlatList
          data={filteredOrders}
          keyExtractor={item => item.id}
          renderItem={renderOrder}
          extraData={{ expandedOrders, expandedItems, printingKey, printFeedback }}
          ListHeaderComponent={renderHeader()}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <View style={styles.emptyContainer}>
              <Text style={styles.emptyIcon}>📭</Text>
              <Text style={styles.empty}>No completed orders for this {selectedPeriod}.</Text>
            </View>
          }
        />
      </View>

      {/* Pure-JS Calendar / Month-Year Picker Modal */}
      <Modal
        visible={isCalendarOpen}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setIsCalendarOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.calendarModalCard}>
            {selectedPeriod === 'month' ? (
              <>
                <View style={styles.calendarHeader}>
                  <TouchableOpacity style={styles.calArrowBtn} onPress={() => setPickerYear(y => y - 1)}>
                    <Text style={styles.calArrowText}>◀</Text>
                  </TouchableOpacity>
                  <Text style={styles.calendarMonthTitle}>{pickerYear}</Text>
                  <TouchableOpacity style={styles.calArrowBtn} onPress={() => setPickerYear(y => y + 1)}>
                    <Text style={styles.calArrowText}>▶</Text>
                  </TouchableOpacity>
                </View>

                <View style={styles.monthGrid}>
                  {SHORT_MONTHS.map((label, monthIdx) => {
                    const key = `${pickerYear}-${String(monthIdx + 1).padStart(2, '0')}`;
                    const hasOrders = orderMonthsSet.has(key);
                    const isSelected = key === selectedMonthKey;
                    const isCurrent = key === currentMonthKey;

                    return (
                      <TouchableOpacity
                        key={key}
                        style={[
                          styles.monthCell,
                          hasOrders && !isSelected && styles.calendarCellHasOrders,
                          isCurrent && !isSelected && styles.calendarCellToday,
                          isSelected && styles.calendarCellSelected,
                        ]}
                        onPress={() => handleSelectMonth(pickerYear, monthIdx)}
                        activeOpacity={0.75}
                      >
                        <Text
                          style={[
                            styles.monthCellText,
                            isSelected && styles.calendarDayTextSelected,
                            isCurrent && !isSelected && styles.calendarDayTextToday,
                          ]}
                        >
                          {label}
                        </Text>
                        {hasOrders ? (
                          <View style={[styles.orderDot, isSelected && styles.orderDotSelected]} />
                        ) : (
                          <View style={styles.orderDotSpacer} />
                        )}
                      </TouchableOpacity>
                    );
                  })}
                </View>

                <View style={styles.calendarLegend}>
                  <View style={styles.legendItem}>
                    <View style={styles.orderDot} />
                    <Text style={styles.legendText}>Has completed orders</Text>
                  </View>
                </View>

                <View style={styles.calendarFooter}>
                  <TouchableOpacity
                    style={styles.calTodayBtn}
                    onPress={() => {
                      jumpToToday();
                      setIsCalendarOpen(false);
                    }}
                  >
                    <Text style={styles.calTodayBtnText}>This Month</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.calCloseBtn}
                    onPress={() => setIsCalendarOpen(false)}
                  >
                    <Text style={styles.calCloseBtnText}>Close</Text>
                  </TouchableOpacity>
                </View>
              </>
            ) : (
              <>
                <View style={styles.calendarHeader}>
                  <TouchableOpacity style={styles.calArrowBtn} onPress={() => shiftCalendarMonth(-1)}>
                    <Text style={styles.calArrowText}>◀</Text>
                  </TouchableOpacity>
                  <Text style={styles.calendarMonthTitle}>{formatMonthLabel(calendarMonth)}</Text>
                  <TouchableOpacity style={styles.calArrowBtn} onPress={() => shiftCalendarMonth(1)}>
                    <Text style={styles.calArrowText}>▶</Text>
                  </TouchableOpacity>
                </View>

                <View style={styles.weekdayRow}>
                  {WEEKDAY_HEADERS.map(label => (
                    <Text key={label} style={styles.weekdayText}>{label}</Text>
                  ))}
                </View>

                <View style={styles.calendarGrid}>
                  {calendarCells.map((cell, index) => {
                    if (!cell.date || !cell.dayKey) {
                      return <View key={`empty-${index}`} style={styles.calendarCell} />;
                    }

                    const cellMs = cell.date.getTime();
                    const isToday = cell.dayKey === todayKey;
                    const hasOrders = orderDaysSet.has(cell.dayKey);
                    const isSelected =
                      selectedPeriod === 'week'
                        ? cellMs >= selectedWeekRange.startMs && cellMs <= selectedWeekRange.endMs
                        : cell.dayKey === selectedDayKey;

                    return (
                      <TouchableOpacity
                        key={cell.dayKey}
                        style={[
                          styles.calendarCell,
                          hasOrders && !isSelected && styles.calendarCellHasOrders,
                          isToday && !isSelected && styles.calendarCellToday,
                          isSelected && styles.calendarCellSelected,
                        ]}
                        onPress={() => handleSelectCalendarDate(cell.date!)}
                        activeOpacity={0.75}
                      >
                        <Text
                          style={[
                            styles.calendarDayText,
                            isSelected && styles.calendarDayTextSelected,
                            isToday && !isSelected && styles.calendarDayTextToday,
                          ]}
                        >
                          {cell.dayNum}
                        </Text>
                        {hasOrders ? (
                          <View
                            style={[
                              styles.orderDot,
                              isSelected && styles.orderDotSelected,
                            ]}
                          />
                        ) : (
                          <View style={styles.orderDotSpacer} />
                        )}
                      </TouchableOpacity>
                    );
                  })}
                </View>

                <View style={styles.calendarLegend}>
                  <View style={styles.legendItem}>
                    <View style={styles.orderDot} />
                    <Text style={styles.legendText}>Has completed orders</Text>
                  </View>
                </View>

                <View style={styles.calendarFooter}>
                  <TouchableOpacity
                    style={styles.calTodayBtn}
                    onPress={() => {
                      jumpToToday();
                      setIsCalendarOpen(false);
                    }}
                  >
                    <Text style={styles.calTodayBtnText}>Today</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.calCloseBtn}
                    onPress={() => setIsCalendarOpen(false)}
                  >
                    <Text style={styles.calCloseBtnText}>Close</Text>
                  </TouchableOpacity>
                </View>
              </>
            )}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FEFBEF',
    paddingTop: Platform.OS === 'android' ? RNStatusBar.currentHeight : 0,
  },

  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: 15,
    paddingBottom: 15,
    borderBottomWidth: 1,
    borderBottomColor: '#f3f1e9',
    backgroundColor: '#FEFBEF',
  },
  backBtn: { paddingRight: 15 },
  backBtnText: { color: '#B82A2B', fontSize: 16, fontWeight: '800' },
  headerTitle: { fontSize: 22, fontWeight: '900', color: '#1A0E00' },

  content: { flex: 1, paddingHorizontal: 18, backgroundColor: '#fdfbf7' },
  listContent: { paddingTop: 16, paddingBottom: 28 },

  // Period Segmented Bar
  segmentedBar: {
    flexDirection: 'row',
    backgroundColor: '#f5f1e6',
    borderRadius: 10,
    padding: 4,
    marginBottom: 12,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 7,
    alignItems: 'center',
  },
  segmentBtnActive: {
    backgroundColor: '#B82A2B',
    elevation: 1,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
  },
  segmentText: { fontSize: 13, fontWeight: '800', color: '#64748b' },
  segmentTextActive: { color: '#fff' },

  // Date Selector Card
  selectorCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#f1eee6',
    paddingVertical: 8,
    paddingHorizontal: 8,
    marginBottom: 10,
    elevation: 1,
  },
  navArrowBtn: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: '#FEFBEF',
    borderWidth: 1,
    borderColor: '#e9e2cf',
    alignItems: 'center',
    justifyContent: 'center',
  },
  navArrowText: { fontSize: 14, fontWeight: '900', color: '#B82A2B' },
  selectorCenter: { flex: 1, alignItems: 'center', paddingHorizontal: 8 },
  selectorTitle: { fontSize: 16, fontWeight: '900', color: '#1A0E00', textAlign: 'center' },
  selectorHint: { fontSize: 11, fontWeight: '600', color: '#94a3b8', marginTop: 2 },

  todayPillBtn: {
    alignSelf: 'center',
    backgroundColor: '#FEFBEF',
    borderWidth: 1,
    borderColor: '#B82A2B',
    paddingVertical: 5,
    paddingHorizontal: 14,
    borderRadius: 16,
    marginBottom: 10,
  },
  todayPillText: { fontSize: 12, fontWeight: '800', color: '#B82A2B' },

  // Export Button
  exportSection: { marginBottom: 14 },
  exportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1A0E00',
    paddingVertical: 13,
    paddingHorizontal: 16,
    borderRadius: 12,
    elevation: 2,
  },
  exportBtnDisabled: {
    backgroundColor: '#cbd5e1',
    elevation: 0,
  },
  exportIcon: { fontSize: 16, marginRight: 8 },
  exportBtnText: { fontSize: 14, fontWeight: '900', color: '#fff' },
  exportInlineNote: {
    fontSize: 12,
    fontWeight: '600',
    color: '#94a3b8',
    textAlign: 'center',
    marginTop: 6,
  },
  feedbackBox: {
    marginTop: 8,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
  },
  feedbackSuccess: { backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' },
  feedbackError: { backgroundColor: '#fef2f2', borderColor: '#fecaca' },
  feedbackText: { fontSize: 12, fontWeight: '700', textAlign: 'center' },
  feedbackSuccessText: { color: '#15803d' },
  feedbackErrorText: { color: '#b91c1c' },

  // Summary Cards
  statsRow: { flexDirection: 'row', gap: 8, marginBottom: 16 },
  summaryCard: {
    flex: 1,
    backgroundColor: '#fff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#f1eee6',
    paddingVertical: 12,
    paddingHorizontal: 10,
    alignItems: 'center',
    elevation: 1,
  },
  summaryCardHero: {
    flex: 1.25,
    backgroundColor: '#B82A2B',
    borderColor: '#991b1b',
  },
  summaryLabelLight: { fontSize: 10, fontWeight: '800', color: '#fecaca', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 3 },
  summaryValueLight: { fontSize: 18, fontWeight: '900', color: '#fff' },
  summaryLabelDark: { fontSize: 10, fontWeight: '800', color: '#64748b', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 3 },
  summaryValueDark: { fontSize: 17, fontWeight: '900', color: '#1A0E00' },

  // Top Selling Items Card
  topItemsCard: {
    backgroundColor: '#fff',
    borderRadius: 14,
    padding: 14,
    marginBottom: 18,
    borderWidth: 1,
    borderColor: '#f1eee6',
    elevation: 1,
  },
  topItemsHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  topItemsTitle: { fontSize: 16, fontWeight: '900', color: '#1A0E00' },
  topItemsMeta: { fontSize: 11, fontWeight: '800', color: '#64748b', backgroundColor: '#f5f1e6', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, overflow: 'hidden' },
  topList: { gap: 8 },
  topItemRow: { paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: '#f6f4ed' },
  topItemRowLast: { paddingBottom: 0, borderBottomWidth: 0 },
  topItemMain: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  rankBadge: { width: 24, height: 24, borderRadius: 12, backgroundColor: '#f5f1e6', alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  rankBadgeFirst: { backgroundColor: '#B82A2B' },
  rankText: { fontSize: 11, fontWeight: '900', color: '#1A0E00' },
  rankTextFirst: { color: '#fff' },
  topItemInfo: { flex: 1 },
  topItemTitleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  topItemName: { flex: 1, fontSize: 13, fontWeight: '800', color: '#1e293b' },
  topItemQty: { fontSize: 12, fontWeight: '900', color: '#B82A2B' },
  topItemSubRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 },
  topItemSubText: { flex: 1, fontSize: 11, fontWeight: '600', color: '#64748b', marginRight: 8 },
  topItemRevenue: { fontSize: 11, fontWeight: '800', color: '#22c55e' },
  barTrack: { height: 5, borderRadius: 3, backgroundColor: '#f5f1e6', marginTop: 5, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: 3, backgroundColor: '#dc6869' },
  barFillFirst: { backgroundColor: '#B82A2B' },
  topEmptyText: { fontSize: 13, fontWeight: '600', color: '#94a3b8', textAlign: 'center', paddingVertical: 10 },

  // Item-Wise Sales Card
  itemSalesCard: {
    backgroundColor: '#fff',
    borderRadius: 14,
    padding: 14,
    marginBottom: 18,
    borderWidth: 1,
    borderColor: '#f1eee6',
    elevation: 1,
  },
  itemSalesHeader: {
    marginBottom: 10,
  },
  itemSalesSummary: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748b',
    marginTop: 2,
  },
  itemSearchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FCF9F2',
    borderWidth: 1,
    borderColor: '#e9e2cf',
    borderRadius: 10,
    paddingHorizontal: 10,
    marginBottom: 10,
  },
  itemSearchIcon: { fontSize: 14, marginRight: 6 },
  itemSearchInput: {
    flex: 1,
    paddingVertical: 9,
    fontSize: 13,
    fontWeight: '600',
    color: '#1A0E00',
  },
  itemSearchClearBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#e9e2cf',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 6,
  },
  itemSearchClearText: { fontSize: 16, fontWeight: '900', color: '#1A0E00', lineHeight: 18 },
  itemSortBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 10,
  },
  itemSortLabel: { fontSize: 11, fontWeight: '800', color: '#64748b', marginRight: 2 },
  sortChip: {
    paddingVertical: 5,
    paddingHorizontal: 11,
    borderRadius: 14,
    backgroundColor: '#f5f1e6',
    borderWidth: 1,
    borderColor: '#ece5d3',
  },
  sortChipActive: {
    backgroundColor: '#B82A2B',
    borderColor: '#991b1b',
  },
  sortChipText: { fontSize: 11, fontWeight: '800', color: '#475569' },
  sortChipTextActive: { color: '#fff' },
  itemSalesEmpty: { paddingVertical: 14, alignItems: 'center' },
  itemSalesEmptyText: { fontSize: 13, fontWeight: '600', color: '#94a3b8', textAlign: 'center' },
  itemSalesList: {
    borderTopWidth: 1,
    borderTopColor: '#f3f1e9',
  },
  itemSalesListOverflow: {
    borderBottomWidth: 1,
    borderBottomColor: '#e9e2cf',
  },
  itemSalesScrollContent: {
    paddingRight: 6,
  },
  itemScrollCue: {
    fontSize: 11,
    fontWeight: '600',
    color: '#94a3b8',
    textAlign: 'center',
    paddingTop: 8,
  },
  itemRowWrap: {
    borderBottomWidth: 1,
    borderBottomColor: '#f3f1e9',
  },
  itemRowWrapLast: { borderBottomWidth: 0 },
  itemRowPressable: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
  },
  itemRowName: { fontSize: 13, fontWeight: '800', color: '#1e293b' },
  itemRowMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 2 },
  itemRowPortion: { fontSize: 11, fontWeight: '600', color: '#64748b' },
  itemRowRevenue: { fontSize: 11, fontWeight: '800', color: '#22c55e' },
  itemRowRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  itemQtyBadge: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
  },
  itemQtyBadgeText: { fontSize: 12, fontWeight: '900', color: '#B82A2B' },
  itemChevron: { fontSize: 13, fontWeight: '900', color: '#94a3b8', width: 12, textAlign: 'center' },
  itemBreakdownBox: {
    backgroundColor: '#FCF9F2',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 10,
    gap: 6,
    borderLeftWidth: 3,
    borderLeftColor: '#B82A2B',
  },
  breakdownLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  breakdownPrimary: { fontSize: 12, fontWeight: '700', color: '#1A0E00' },
  breakdownSecondary: { fontSize: 11, fontWeight: '600', color: '#64748b', marginTop: 1 },
  breakdownValue: { fontSize: 12, fontWeight: '800', color: '#B82A2B' },
  breakdownEmpty: { fontSize: 12, fontStyle: 'italic', color: '#94a3b8' },

  // Month Picker Grid
  monthGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  monthCell: {
    width: '30.5%',
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthCellText: { fontSize: 14, fontWeight: '800', color: '#1A0E00' },

  // Orders List
  ordersHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  subHeader: { fontSize: 18, fontWeight: '800', color: '#1A0E00' },
  ordersCountBadge: { fontSize: 12, fontWeight: '800', color: '#64748b', backgroundColor: '#f5f1e6', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 10, overflow: 'hidden' },

  orderCard: {
    backgroundColor: '#fff',
    borderRadius: 12,
    marginBottom: 12,
    borderLeftWidth: 5,
    borderLeftColor: '#B82A2B',
    borderTopWidth: 1,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: '#f1eee6',
    elevation: 1,
    overflow: 'hidden',
  },
  orderHeaderPressable: {
    padding: 15,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  orderCardLeft: { flexDirection: 'row', alignItems: 'center', flex: 1, paddingRight: 8 },
  orderCardRight: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  receiptIcon: { fontSize: 18, marginRight: 10 },
  tableRowInline: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  tableText: { fontSize: 15, fontWeight: '800', color: '#1e293b' },
  billNoBadge: { fontSize: 11, fontWeight: '900', color: '#B82A2B', backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, overflow: 'hidden' },
  orderCompactTime: { fontSize: 11, fontWeight: '600', color: '#94a3b8', marginTop: 2 },
  revenueText: { fontSize: 16, fontWeight: '900', color: '#22c55e' },
  chevron: { fontSize: 15, fontWeight: '900', color: '#94a3b8', width: 14, textAlign: 'center' },

  expandedPanel: {
    borderTopWidth: 1,
    borderTopColor: '#f1eee6',
    backgroundColor: '#FCF9F2',
    paddingHorizontal: 15,
    paddingVertical: 12,
  },
  expandedMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#eee9db',
  },
  expandedMetaText: { fontSize: 12, fontWeight: '700', color: '#64748b' },
  expandedMetaTotal: { fontSize: 12, fontWeight: '900', color: '#1A0E00' },

  expandedItemsList: { gap: 8 },
  expandedItemRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 },
  expandedItemLeft: { flex: 1 },
  expandedItemName: { fontSize: 14, fontWeight: '700', color: '#334155' },
  expandedItemQty: { fontWeight: '900', color: '#B82A2B' },
  expandedBadges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  portionBadge: { fontSize: 10, fontWeight: '800', color: '#475569', backgroundColor: '#ede8da', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, overflow: 'hidden' },
  typeBadge: { fontSize: 10, fontWeight: '800', color: '#0284c7', backgroundColor: '#e0f2fe', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, overflow: 'hidden' },
  parcelBadge: { color: '#b45309', backgroundColor: '#fef3c7' },
  expandedItemPrice: { fontSize: 13, fontWeight: '800', color: '#1e293b' },
  expandedEmptyItems: { fontSize: 13, color: '#94a3b8', fontStyle: 'italic' },

  expandedNoteBox: { marginTop: 10, backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', borderLeftWidth: 3, borderLeftColor: '#B82A2B', borderRadius: 6, paddingHorizontal: 10, paddingVertical: 7 },
  expandedNoteLabel: { fontSize: 10, fontWeight: '900', color: '#B82A2B', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 2 },
  expandedWokNoteBox: { marginTop: 8, backgroundColor: '#fffbeb', borderWidth: 1, borderColor: '#fde68a', borderLeftWidth: 3, borderLeftColor: '#d97706', borderRadius: 6, paddingHorizontal: 10, paddingVertical: 7 },
  expandedWokNoteLabel: { fontSize: 10, fontWeight: '900', color: '#b45309', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 2 },
  expandedNoteText: { fontSize: 13, fontWeight: '600', color: '#1A0E00' },

  reprintRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  reprintBtn: { flex: 1, paddingVertical: 8, borderRadius: 8, backgroundColor: '#fff', borderWidth: 1, borderColor: '#e7d9b9', alignItems: 'center', justifyContent: 'center' },
  reprintBillBtn: { backgroundColor: '#B82A2B', borderColor: '#991b1b' },
  reprintBtnDisabled: { opacity: 0.6 },
  reprintBtnText: { fontSize: 12, fontWeight: '800', color: '#1A0E00' },
  reprintBillBtnText: { fontSize: 12, fontWeight: '800', color: '#fff' },
  printFeedbackText: { fontSize: 11, fontWeight: '700', marginTop: 6 },
  printFeedbackError: { color: '#b91c1c' },
  printFeedbackWarning: { color: '#b45309' },
  printFeedbackSuccess: { color: '#15803d' },

  emptyContainer: { alignItems: 'center', marginTop: 32 },
  emptyIcon: { fontSize: 38, marginBottom: 8 },
  empty: { color: '#94a3b8', fontSize: 14, fontWeight: '600', textAlign: 'center' },

  // Calendar Modal
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(26, 14, 0, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 18,
  },
  calendarModalCard: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#FEFBEF',
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e7d9b9',
    elevation: 6,
  },
  calendarHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  calArrowBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#ece5d3',
    alignItems: 'center',
    justifyContent: 'center',
  },
  calArrowText: { fontSize: 13, fontWeight: '900', color: '#B82A2B' },
  calendarMonthTitle: { fontSize: 16, fontWeight: '900', color: '#1A0E00' },

  weekdayRow: { flexDirection: 'row', marginBottom: 6 },
  weekdayText: { flex: 1, textAlign: 'center', fontSize: 11, fontWeight: '800', color: '#64748b' },

  calendarGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  calendarCell: {
    width: '14.2857%',
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
    marginVertical: 2,
  },
  calendarCellHasOrders: { backgroundColor: '#fff' },
  calendarCellToday: { borderWidth: 1.5, borderColor: '#B82A2B' },
  calendarCellSelected: { backgroundColor: '#B82A2B' },
  calendarDayText: { fontSize: 13, fontWeight: '700', color: '#1A0E00' },
  calendarDayTextToday: { color: '#B82A2B', fontWeight: '900' },
  calendarDayTextSelected: { color: '#fff', fontWeight: '900' },
  orderDot: { width: 5, height: 5, borderRadius: 2.5, backgroundColor: '#B82A2B', marginTop: 2 },
  orderDotSelected: { backgroundColor: '#fff' },
  orderDotSpacer: { width: 5, height: 5, marginTop: 2 },

  calendarLegend: { marginTop: 10, alignItems: 'center' },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendText: { fontSize: 11, fontWeight: '600', color: '#64748b' },

  calendarFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 10,
    marginTop: 14,
  },
  calTodayBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#B82A2B',
    alignItems: 'center',
  },
  calTodayBtnText: { fontSize: 13, fontWeight: '800', color: '#B82A2B' },
  calCloseBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#1A0E00',
    alignItems: 'center',
  },
  calCloseBtnText: { fontSize: 13, fontWeight: '800', color: '#fff' },
});
