import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Platform,
  SafeAreaView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { useRouter } from 'expo-router';
import { db } from '../../firebaseConfig';
import {
  aggregateTopItems,
  computeRevenueStats,
  filterOrdersInRange,
  formatBillNumber,
  formatCurrency,
  formatOrderTime,
  formatPortionBreakdown,
  formatRangeLabel,
  getDayKey,
  getDayRange,
  getMonthRange,
  getWeekRange,
  OrderRecord,
  parseOrderDate,
  parseOrderItems,
  SalesPeriod,
} from '../utils/salesUtils';
import { printBill, printKot } from '../utils/thermalPrinter';

const PERIOD_OPTIONS: { key: SalesPeriod; label: string }[] = [
  { key: 'day', label: 'Today' },
  { key: 'week', label: 'This Week' },
  { key: 'month', label: 'This Month' },
];

const dateFromDayKey = (dayKey: string): Date => {
  const [y, m, d] = dayKey.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
};

export default function Analytics() {
  const [completedOrders, setCompletedOrders] = useState<OrderRecord[]>([]);
  const [expandedOrders, setExpandedOrders] = useState<Record<string, boolean>>({});
  const [selectedPeriod, setSelectedPeriod] = useState<SalesPeriod>('day');
  const [todayKey, setTodayKey] = useState<string>(() => getDayKey(new Date()));
  const [printingKey, setPrintingKey] = useState<string | null>(null);
  const [printFeedback, setPrintFeedback] = useState<Record<string, { type: 'success' | 'warning' | 'error'; message: string }>>({});
  const router = useRouter();

  // Keep todayKey synced across midnight while the screen remains open
  useEffect(() => {
    const syncToday = () => {
      const nextKey = getDayKey(new Date());
      setTodayKey(prev => (prev !== nextKey ? nextKey : prev));
    };

    const interval = setInterval(syncToday, 60000);
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') syncToday();
    });

    return () => {
      clearInterval(interval);
      appStateSub.remove();
    };
  }, []);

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

  const toggleOrder = (orderId: string) => {
    setExpandedOrders(prev => ({
      ...prev,
      [orderId]: !prev[orderId],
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

  const {
    todayRange,
    weekRange,
    monthRange,
    todayOrders,
    weekOrders,
    monthOrders,
    todayStats,
    weekStats,
    monthStats,
  } = useMemo(() => {
    const anchor = dateFromDayKey(todayKey);
    const dayR = getDayRange(anchor);
    const weekR = getWeekRange(anchor);
    const monthR = getMonthRange(anchor);

    const dayList = filterOrdersInRange(completedOrders, dayR);
    const weekList = filterOrdersInRange(completedOrders, weekR);
    const monthList = filterOrdersInRange(completedOrders, monthR);

    return {
      todayRange: dayR,
      weekRange: weekR,
      monthRange: monthR,
      todayOrders: dayList,
      weekOrders: weekList,
      monthOrders: monthList,
      todayStats: computeRevenueStats(dayList),
      weekStats: computeRevenueStats(weekList),
      monthStats: computeRevenueStats(monthList),
    };
  }, [completedOrders, todayKey]);

  const { topItems, periodOrderCount } = useMemo(() => {
    const matching =
      selectedPeriod === 'day'
        ? todayOrders
        : selectedPeriod === 'week'
          ? weekOrders
          : monthOrders;

    return {
      topItems: aggregateTopItems(matching).slice(0, 3),
      periodOrderCount: matching.length,
    };
  }, [selectedPeriod, todayOrders, weekOrders, monthOrders]);

  const maxTopQty = topItems.length > 0 ? topItems[0].qty : 1;

  const renderHeader = () => (
    <View>
      <Text style={styles.sectionTitle}>Revenue Collected</Text>

      <View style={styles.revenueSection}>
        <View style={styles.todayRevenueCard}>
          <View style={styles.todayCardTop}>
            <Text style={styles.statLabelLight}>Today</Text>
            <Text style={styles.todayDateBadge}>{formatRangeLabel('day', todayRange)}</Text>
          </View>
          <Text style={styles.statValueHero}>{formatCurrency(todayStats.totalRevenue)}</Text>
          <Text style={styles.statSubLight}>
            {todayStats.orderCount} {todayStats.orderCount === 1 ? 'order' : 'orders'} completed
          </Text>
        </View>

        <View style={styles.periodCardsRow}>
          <View style={styles.periodStatCard}>
            <Text style={styles.statLabelDark}>This Week</Text>
            <Text style={styles.statValueDark}>{formatCurrency(weekStats.totalRevenue)}</Text>
            <Text style={styles.statOrdersDark}>
              {weekStats.orderCount} {weekStats.orderCount === 1 ? 'order' : 'orders'}
            </Text>
            <Text style={styles.statRangeText} numberOfLines={1}>
              {formatRangeLabel('week', weekRange)}
            </Text>
          </View>

          <View style={styles.periodStatCard}>
            <Text style={styles.statLabelDark}>This Month</Text>
            <Text style={styles.statValueDark}>{formatCurrency(monthStats.totalRevenue)}</Text>
            <Text style={styles.statOrdersDark}>
              {monthStats.orderCount} {monthStats.orderCount === 1 ? 'order' : 'orders'}
            </Text>
            <Text style={styles.statRangeText} numberOfLines={1}>
              {formatRangeLabel('month', monthRange)}
            </Text>
          </View>
        </View>
      </View>

      {/* Top 3 Selling Items Card */}
      <View style={styles.topItemsCard}>
        <View style={styles.topItemsHeader}>
          <Text style={styles.topItemsTitle}>🔥 Top 3 Selling Items</Text>
          <Text style={styles.topItemsMeta}>
            {periodOrderCount} {periodOrderCount === 1 ? 'order' : 'orders'}
          </Text>
        </View>

        <View style={styles.segmentedBar}>
          {PERIOD_OPTIONS.map(option => {
            const isActive = selectedPeriod === option.key;
            return (
              <TouchableOpacity
                key={option.key}
                style={[styles.segmentBtn, isActive && styles.segmentBtnActive]}
                onPress={() => setSelectedPeriod(option.key)}
                activeOpacity={0.8}
              >
                <Text style={[styles.segmentText, isActive && styles.segmentTextActive]}>
                  {option.label}
                </Text>
              </TouchableOpacity>
            );
          })}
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
                        <Text style={styles.topItemName} numberOfLines={1}>
                          {entry.name}
                        </Text>
                        <Text style={styles.topItemQty}>{entry.qty} sold</Text>
                      </View>

                      {(portionSummary || entry.hasRevenue) ? (
                        <View style={styles.topItemSubRow}>
                          <Text style={styles.topItemSubText} numberOfLines={1}>
                            {portionSummary}
                          </Text>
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
          <View style={styles.topEmptyContainer}>
            <Text style={styles.topEmptyIcon}>🥢</Text>
            <Text style={styles.topEmptyText}>
              No completed orders {selectedPeriod === 'day' ? 'today' : selectedPeriod === 'week' ? 'this week (Mon–Sun)' : 'this month'} yet.
            </Text>
          </View>
        )}

        <TouchableOpacity
          style={styles.allItemsLink}
          onPress={() => router.push('/history')}
          activeOpacity={0.75}
        >
          <Text style={styles.allItemsLinkText}>Check All Items by Day / Week / Month →</Text>
        </TouchableOpacity>
      </View>

      <TouchableOpacity
        style={styles.historyLinkBtn}
        onPress={() => router.push('/history')}
        activeOpacity={0.8}
      >
        <View>
          <Text style={styles.historyLinkTitle}>📅 View Past Days & Export Excel →</Text>
          <Text style={styles.historyLinkSub}>Browse by day, week, or month & download .xlsx reports</Text>
        </View>
      </TouchableOpacity>

      <View style={styles.ordersHeaderRow}>
        <Text style={styles.subHeader}>Today&apos;s Orders</Text>
        <Text style={styles.ordersCountBadge}>
          {todayOrders.length} {todayOrders.length === 1 ? 'order' : 'orders'}
        </Text>
      </View>
    </View>
  );

  const renderItem = ({ item }: { item: OrderRecord }) => {
    const isExpanded = !!expandedOrders[item.id];
    const parsedItems = isExpanded ? parseOrderItems(item.items_json) : [];
    const formattedTime = isExpanded ? formatOrderTime(parseOrderDate(item), false) : null;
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
            <Text style={styles.tableText}>{item.table_id}</Text>
            {billLabel ? (
              <Text style={styles.billNoBadge}>{billLabel}</Text>
            ) : null}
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
        <Text style={styles.headerTitle}>Analytics</Text>
      </View>

      <View style={styles.content}>
        <FlatList
          data={todayOrders}
          keyExtractor={item => item.id}
          renderItem={renderItem}
          extraData={{ expandedOrders, printingKey, printFeedback }}
          ListHeaderComponent={renderHeader()}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <View style={styles.emptyContainer}>
              <Text style={styles.emptyIcon}>🍽️</Text>
              <Text style={styles.empty}>No completed orders yet today.</Text>
            </View>
          }
        />
      </View>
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
  listContent: { paddingTop: 18, paddingBottom: 28 },

  sectionTitle: { fontSize: 18, fontWeight: '900', color: '#1A0E00', marginBottom: 12 },

  revenueSection: { gap: 10, marginBottom: 20 },
  todayRevenueCard: {
    backgroundColor: '#B82A2B',
    borderColor: '#991b1b',
    borderWidth: 1,
    borderRadius: 16,
    padding: 18,
    elevation: 3,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 4,
  },
  todayCardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  todayDateBadge: {
    fontSize: 11,
    fontWeight: '800',
    color: '#fff',
    backgroundColor: 'rgba(255,255,255,0.18)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
    overflow: 'hidden',
  },
  statLabelLight: { color: '#fecaca', fontSize: 13, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.6 },
  statValueHero: { color: '#fff', fontSize: 32, fontWeight: '900', marginVertical: 2 },
  statSubLight: { color: '#fee2e2', fontSize: 13, fontWeight: '700' },

  periodCardsRow: { flexDirection: 'row', gap: 10 },
  periodStatCard: {
    flex: 1,
    backgroundColor: '#fff',
    borderColor: '#f1eee6',
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 3,
  },
  statLabelDark: { color: '#64748b', fontSize: 11, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 },
  statValueDark: { color: '#1A0E00', fontSize: 22, fontWeight: '900' },
  statOrdersDark: { color: '#B82A2B', fontSize: 12, fontWeight: '800', marginTop: 2 },
  statRangeText: { color: '#94a3b8', fontSize: 11, fontWeight: '600', marginTop: 2 },

  // Most Selling Items styles
  topItemsCard: {
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 16,
    marginBottom: 18,
    borderWidth: 1,
    borderColor: '#f1eee6',
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 3,
  },
  topItemsHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  topItemsTitle: { fontSize: 17, fontWeight: '900', color: '#1A0E00' },
  topItemsMeta: { fontSize: 12, fontWeight: '700', color: '#64748b' },

  segmentedBar: {
    flexDirection: 'row',
    backgroundColor: '#f5f1e6',
    borderRadius: 10,
    padding: 4,
    marginBottom: 14,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 8,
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
  segmentText: { fontSize: 12, fontWeight: '800', color: '#64748b' },
  segmentTextActive: { color: '#fff' },

  topList: { gap: 10 },
  topItemRow: { paddingBottom: 10, borderBottomWidth: 1, borderBottomColor: '#f6f4ed' },
  topItemRowLast: { paddingBottom: 0, borderBottomWidth: 0 },
  topItemMain: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  rankBadge: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: '#f5f1e6',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  rankBadgeFirst: { backgroundColor: '#B82A2B' },
  rankText: { fontSize: 12, fontWeight: '900', color: '#1A0E00' },
  rankTextFirst: { color: '#fff' },
  topItemInfo: { flex: 1 },
  topItemTitleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  topItemName: { flex: 1, fontSize: 14, fontWeight: '800', color: '#1e293b' },
  topItemQty: { fontSize: 13, fontWeight: '900', color: '#B82A2B' },
  topItemSubRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 2,
  },
  topItemSubText: { flex: 1, fontSize: 11, fontWeight: '600', color: '#64748b', marginRight: 8 },
  topItemRevenue: { fontSize: 11, fontWeight: '800', color: '#22c55e' },
  barTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: '#f5f1e6',
    marginTop: 6,
    overflow: 'hidden',
  },
  barFill: {
    height: '100%',
    borderRadius: 3,
    backgroundColor: '#dc6869',
  },
  barFillFirst: { backgroundColor: '#B82A2B' },

  topEmptyContainer: { alignItems: 'center', paddingVertical: 18 },
  topEmptyIcon: { fontSize: 28, marginBottom: 6 },
  topEmptyText: { color: '#94a3b8', fontSize: 13, fontWeight: '600', textAlign: 'center' },

  allItemsLink: {
    marginTop: 12,
    paddingTop: 11,
    borderTopWidth: 1,
    borderTopColor: '#f3f1e9',
    alignItems: 'center',
  },
  allItemsLinkText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#B82A2B',
  },

  historyLinkBtn: {
    backgroundColor: '#FEFBEF',
    borderWidth: 1.5,
    borderColor: '#e7d9b9',
    borderLeftWidth: 4,
    borderLeftColor: '#B82A2B',
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    marginBottom: 18,
  },
  historyLinkTitle: { fontSize: 14, fontWeight: '900', color: '#B82A2B' },
  historyLinkSub: { fontSize: 12, fontWeight: '600', color: '#64748b', marginTop: 2 },

  ordersHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  subHeader: { fontSize: 18, fontWeight: '800', color: '#1A0E00' },
  ordersCountBadge: {
    fontSize: 12,
    fontWeight: '800',
    color: '#64748b',
    backgroundColor: '#f5f1e6',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
    overflow: 'hidden',
  },
  
  orderCard: { 
    backgroundColor: '#fff', 
    borderRadius: 12, 
    marginBottom: 12, 
    borderLeftWidth: 5,
    borderLeftColor: '#B82A2B',
    elevation: 1,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
    borderTopWidth: 1,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: '#f1eee6',
    overflow: 'hidden',
  },
  orderHeaderPressable: {
    padding: 16,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  orderCardLeft: { flexDirection: 'row', alignItems: 'center', flex: 1, paddingRight: 8, flexWrap: 'wrap', gap: 6 },
  orderCardRight: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  receiptIcon: { fontSize: 18, marginRight: 4 },
  tableText: { fontSize: 15, fontWeight: '800', color: '#1e293b' },
  billNoBadge: { fontSize: 11, fontWeight: '900', color: '#B82A2B', backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, overflow: 'hidden' },
  revenueText: { fontSize: 16, fontWeight: '900', color: '#22c55e' },
  chevron: { fontSize: 15, fontWeight: '900', color: '#94a3b8', width: 14, textAlign: 'center' },

  // Expanded order details styles
  expandedPanel: {
    borderTopWidth: 1,
    borderTopColor: '#f1eee6',
    backgroundColor: '#FCF9F2',
    paddingHorizontal: 16,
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
  expandedItemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 10,
  },
  expandedItemLeft: { flex: 1 },
  expandedItemName: { fontSize: 14, fontWeight: '700', color: '#334155' },
  expandedItemQty: { fontWeight: '900', color: '#B82A2B' },
  expandedBadges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  portionBadge: {
    fontSize: 10,
    fontWeight: '800',
    color: '#475569',
    backgroundColor: '#ede8da',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    overflow: 'hidden',
  },
  typeBadge: {
    fontSize: 10,
    fontWeight: '800',
    color: '#0284c7',
    backgroundColor: '#e0f2fe',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    overflow: 'hidden',
  },
  parcelBadge: {
    color: '#b45309',
    backgroundColor: '#fef3c7',
  },
  expandedItemPrice: { fontSize: 13, fontWeight: '800', color: '#1e293b' },
  expandedEmptyItems: { fontSize: 13, color: '#94a3b8', fontStyle: 'italic' },

  expandedNoteBox: {
    marginTop: 10,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderLeftWidth: 3,
    borderLeftColor: '#B82A2B',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  expandedNoteLabel: { fontSize: 10, fontWeight: '900', color: '#B82A2B', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 2 },
  expandedWokNoteBox: {
    marginTop: 8,
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fde68a',
    borderLeftWidth: 3,
    borderLeftColor: '#d97706',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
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
  
  emptyContainer: { alignItems: 'center', marginTop: 30, marginBottom: 20 },
  emptyIcon: { fontSize: 40, marginBottom: 10 },
  empty: { color: '#94a3b8', fontSize: 15, fontWeight: '600' },
});
