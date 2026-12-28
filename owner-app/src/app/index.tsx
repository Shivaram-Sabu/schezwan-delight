import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View, FlatList, TouchableOpacity, SafeAreaView, Alert, Platform, StatusBar as RNStatusBar, Image, ActivityIndicator } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { signOut } from 'firebase/auth';
import { collection, query, where, onSnapshot, doc, updateDoc, deleteDoc } from 'firebase/firestore';
import { auth, db } from '../../firebaseConfig';
import { useFocusEffect, useRouter } from 'expo-router';
import { formatBillNumber, OrderRecord } from '../utils/salesUtils';
import { assignBillNumberIfMissing } from '../utils/billCounter';
import { isNativeBluetoothAvailable, loadPrinterSettings, printBill, printKot } from '../utils/thermalPrinter';

interface CartItem {
  id: string;
  name: string;
  price: number;
  qty: number;
  orderType?: 'dine-in' | 'parcel';
  portion?: 'Half' | 'Full';
}

interface Order extends OrderRecord {
  items_json: string;
}

export default function Dashboard() {
  const [activeOrders, setActiveOrders] = useState<Order[]>([]);
  const [pendingOrders, setPendingOrders] = useState<Order[]>([]);
  const [hasSavedPrinter, setHasSavedPrinter] = useState(false);
  const [printingKey, setPrintingKey] = useState<string | null>(null);
  const [printBanner, setPrintBanner] = useState<{ type: 'error' | 'warning' | 'success'; message: string } | null>(null);
  const router = useRouter();

  useFocusEffect(
    useCallback(() => {
      let active = true;
      loadPrinterSettings().then(settings => {
        if (active) setHasSavedPrinter(Boolean(settings.printerAddress.trim()));
      });
      return () => {
        active = false;
      };
    }, [])
  );

  useEffect(() => {
    // Listen for ACTIVE orders (Kitchen Feed)
    const qActive = query(collection(db, 'orders'), where('status', '==', 'ACTIVE'));
    const unsubActive = onSnapshot(qActive, (snapshot) => {
      const fetched = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })) as Order[];
      setActiveOrders(fetched);
    });

    // Listen for PENDING orders (Web QR Orders)
    const qPending = query(collection(db, 'orders'), where('status', '==', 'PENDING'));
    const unsubPending = onSnapshot(qPending, (snapshot) => {
      const fetched = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })) as Order[];
      setPendingOrders(fetched);
    });
    
    return () => {
      unsubActive();
      unsubPending();
    };
  }, []);

  const acceptOrder = async (order: Order) => {
    try {
      await updateDoc(doc(db, 'orders', order.id), { status: 'ACTIVE' });
    } catch (error) {
      if (Platform.OS === 'web') window.alert("Error accepting order.");
      else Alert.alert("Error", "Could not accept order.");
      return;
    }

    // Auto-print KOT asynchronously on native Android without blocking or reverting the accepted order
    (async () => {
      try {
        const settings = await loadPrinterSettings();
        if (!settings.autoPrintKot || !settings.printerAddress.trim() || !isNativeBluetoothAvailable()) {
          return;
        }
        const result = await printKot(order);
        if (!result.ok) {
          setPrintBanner({
            type: 'error',
            message: `Order accepted, but KOT did not print: ${result.error || 'Unknown error'}. Tap KOT on the active card to retry.`,
          });
        }
      } catch {
        setPrintBanner({
          type: 'error',
          message: 'Order accepted, but KOT did not print. Tap KOT on the active card to retry.',
        });
      }
    })();
  };

  const handlePrintAction = async (order: Order, kind: 'kot' | 'bill') => {
    const key = `${order.id}:${kind}`;
    setPrintingKey(key);
    setPrintBanner(null);
    try {
      const result = kind === 'kot' ? await printKot(order) : await printBill(order);
      if (result.ok) {
        if (result.warning) {
          setPrintBanner({
            type: 'warning',
            message: result.warning,
          });
        } else if (result.mode === 'bluetooth') {
          const billTag = result.billNumber ? ` (${formatBillNumber(result.billNumber)})` : '';
          setPrintBanner({
            type: 'success',
            message:
              kind === 'kot'
                ? `KOT printed for ${order.table_id}.`
                : `Bill${billTag} printed for ${order.table_id}.`,
          });
        }
      } else {
        setPrintBanner({
          type: 'error',
          message: result.warning
            ? `${result.error || `Could not print ${kind.toUpperCase()}.`} (${result.warning})`
            : result.error || `Could not print ${kind.toUpperCase()}.`,
        });
      }
    } finally {
      setPrintingKey(null);
    }
  };

  const rejectOrder = async (orderId: string) => {
    try {
      await deleteDoc(doc(db, 'orders', orderId));
    } catch (error) {
      if (Platform.OS === 'web') window.alert("Error rejecting order.");
    }
  };

  const closeBill = async (order: Order) => {
    try {
      await assignBillNumberIfMissing(order, { markCompleted: true });
    } catch (counterError) {
      // Fallback: never block closing a table if the counter transaction fails (e.g., offline or rule pending)
      try {
        await updateDoc(doc(db, 'orders', order.id), { status: 'COMPLETED' });
        const reason = counterError instanceof Error && counterError.message ? ` (${counterError.message})` : '';
        setPrintBanner({
          type: 'warning',
          message: `Order completed, but Bill No could not be assigned${reason}.`,
        });
      } catch {
        if (Platform.OS === 'web') window.alert("Error: Could not close bill.");
        else Alert.alert("Error", "Could not close bill.");
      }
    }
  };

  const removeIndividualItem = async (orderId: string, itemsJson: string, indexToRemove: number) => {
    try {
      const items: CartItem[] = JSON.parse(itemsJson);
      items.splice(indexToRemove, 1);
      
      const newTotal = items.reduce((sum, item) => sum + (item.price * item.qty), 0);
      
      if (items.length === 0) {
        await deleteDoc(doc(db, 'orders', orderId));
      } else {
        await updateDoc(doc(db, 'orders', orderId), {
          items_json: JSON.stringify(items),
          wave_total: newTotal
        });
      }
    } catch (error) {
      console.error("Error removing item", error);
    }
  };

  const handleSignOut = () => {
    const performSignOut = async () => {
      try {
        await signOut(auth);
      } catch {
        if (Platform.OS === 'web') window.alert('Could not sign out. Please try again.');
        else Alert.alert('Error', 'Could not sign out. Please try again.');
      }
    };

    if (Platform.OS === 'web') {
      if (window.confirm('Sign out of the owner dashboard?')) {
        performSignOut();
      }
    } else {
      Alert.alert('Sign Out', 'Sign out of the owner dashboard?', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign Out', style: 'destructive', onPress: performSignOut },
      ]);
    }
  };

  const renderPendingSection = () => {
    if (pendingOrders.length === 0) return null;

    return (
      <View style={styles.pendingContainer}>
        <Text style={styles.pendingSectionTitle}>🚨 Pending Web Orders</Text>
        {pendingOrders.map(item => {
          let parsedItems: CartItem[] = [];
          try { parsedItems = JSON.parse(item.items_json || '[]'); } catch (e) {}

          return (
            <View key={item.id} style={styles.pendingCard}>
              <View style={styles.pendingHeader}>
                <Text style={styles.pendingTableText}>📍 {item.table_id}</Text>
                <Text style={styles.pendingTotalText}>₹{item.wave_total}</Text>
              </View>

              <View style={styles.itemsContainer}>
                {parsedItems.map((food, index) => (
                  <View key={index} style={styles.dishRow}>
                    <Text style={styles.dishName}>
                      <Text style={styles.dishQty}>{food.qty}x </Text>
                      {food.name} {food.portion ? `(${food.portion})` : ''}
                    </Text>
                  </View>
                ))}
              </View>

              {item.notes?.trim() ? (
                <View style={styles.noteBox}>
                  <Text style={styles.noteLabel}>📝 Special Instructions</Text>
                  <Text style={styles.noteText}>{item.notes.trim()}</Text>
                </View>
              ) : null}

              <View style={styles.actionRow}>
                <TouchableOpacity style={styles.rejectBtn} onPress={() => rejectOrder(item.id)}>
                  <Text style={styles.actionBtnText}>✕ Reject</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.acceptBtn} onPress={() => acceptOrder(item)}>
                  <Text style={styles.actionBtnText}>✓ Accept</Text>
                </TouchableOpacity>
              </View>
            </View>
          );
        })}
      </View>
    );
  };

  const renderOrder = ({ item }: { item: Order }) => {
    let parsedItems: CartItem[] = [];
    try { parsedItems = JSON.parse(item.items_json || '[]'); } catch (e) {}
    const billLabel = formatBillNumber(item.bill_number);

    return (
      <View style={styles.orderCard}>
        <View style={styles.orderCardHeader}>
          <View style={styles.orderCardHeaderLeft}>
            <Text style={styles.tableIdText}>📍 {item.table_id}</Text>
            {billLabel ? (
              <View style={styles.billNoPill}>
                <Text style={styles.billNoPillText}>Bill {billLabel}</Text>
              </View>
            ) : null}
          </View>
          <Text style={styles.totalText}>₹{item.wave_total}</Text>
        </View>

        <View style={styles.itemsContainer}>
          {parsedItems.length > 0 ? (
            parsedItems.map((food, index) => (
              <View key={index} style={styles.dishRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.dishName}>
                    <Text style={styles.dishQty}>{food.qty}x </Text>
                    {food.name} {food.portion ? `(${food.portion})` : ''}
                  </Text>
                  
                  {food.orderType && (
                    <Text style={[styles.typeBadgeText, { color: food.orderType === 'parcel' ? '#d97706' : '#0284c7' }]}>
                      {food.orderType === 'parcel' ? '🎒 PARCEL' : '🍽️ DINE-IN'}
                    </Text>
                  )}
                </View>
                
                <TouchableOpacity onPress={() => removeIndividualItem(item.id, item.items_json, index)} style={styles.removeBtn}>
                  <Text style={styles.removeIcon}>❌</Text>
                </TouchableOpacity>
              </View>
            ))
          ) : (
            <Text style={styles.emptyItems}>No items found</Text>
          )}
        </View>

        {item.notes?.trim() ? (
          <View style={styles.noteBox}>
            <Text style={styles.noteLabel}>📝 Special Instructions</Text>
            <Text style={styles.noteText}>{item.notes.trim()}</Text>
          </View>
        ) : null}

        <View style={styles.orderCardFooter}>
          <View style={styles.printBtnGroup}>
            <TouchableOpacity
              style={[styles.printChipBtn, printingKey === `${item.id}:kot` && styles.printChipBtnDisabled]}
              onPress={() => handlePrintAction(item, 'kot')}
              disabled={printingKey === `${item.id}:kot`}
              activeOpacity={0.8}
            >
              {printingKey === `${item.id}:kot` ? (
                <ActivityIndicator size="small" color="#1A0E00" />
              ) : (
                <Text style={styles.printChipText}>🖨 KOT</Text>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.printChipBtn, printingKey === `${item.id}:bill` && styles.printChipBtnDisabled]}
              onPress={() => handlePrintAction(item, 'bill')}
              disabled={printingKey === `${item.id}:bill`}
              activeOpacity={0.8}
            >
              {printingKey === `${item.id}:bill` ? (
                <ActivityIndicator size="small" color="#1A0E00" />
              ) : (
                <Text style={styles.printChipText}>🧾 Bill</Text>
              )}
            </TouchableOpacity>
          </View>

          <TouchableOpacity style={styles.serveBtn} onPress={() => closeBill(item)}>
            <Text style={styles.serveBtnText}>🍽️ Serve / Close Bill</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="dark" />
      
      <View style={styles.header}>
        <View style={styles.brandContainer}>
          <Image
            source={require('../../assets/logo-transparent.png')}
            style={styles.brandLogo}
            resizeMode="contain"
          />
          <View>
            <Text style={styles.brandTitle}>Schezwan</Text>
            <Text style={styles.brandSubtitle}>DELIGHT</Text>
          </View>
        </View>
        <View style={styles.headerRight}>
          <TouchableOpacity style={styles.printerPill} onPress={() => router.push('/printer')} activeOpacity={0.8}>
            <Text style={styles.printerPillText}>🖨 Printer</Text>
            {hasSavedPrinter ? <View style={styles.printerDot} /> : null}
          </TouchableOpacity>
          <View style={styles.liveBadge}>
            <Text style={styles.liveBadgeText}>🟢 Active</Text>
          </View>
        </View>
      </View>

      <View style={styles.sessionBar}>
        <Text style={styles.sessionEmail} numberOfLines={1}>
          👤 {auth.currentUser?.email || 'Owner'}
        </Text>
        <TouchableOpacity style={styles.signOutBtn} onPress={handleSignOut} activeOpacity={0.8}>
          <Text style={styles.signOutBtnText}>Sign Out</Text>
        </TouchableOpacity>
      </View>
      
      <View style={styles.navStrip}>
        <TouchableOpacity style={[styles.navBtn, { borderLeftColor: '#3b82f6' }]} onPress={() => router.push('/pos')}>
          <Text style={styles.navBtnText}>🛒 Take Order</Text>
        </TouchableOpacity>
        
        <TouchableOpacity style={[styles.navBtn, { borderLeftColor: '#22c55e' }]} onPress={() => router.push('/menu')}>
          <Text style={styles.navBtnText}>📋 Menu</Text>
        </TouchableOpacity>
        
        <TouchableOpacity style={[styles.navBtn, { borderLeftColor: '#f59e0b' }]} onPress={() => router.push('/analytics')}>
          <Text style={styles.navBtnText}>📊 Analytics</Text>
        </TouchableOpacity>

        <TouchableOpacity style={[styles.navBtn, { borderLeftColor: '#B82A2B' }]} onPress={() => router.push('/history')}>
          <Text style={styles.navBtnText}>📅 History</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.feedContainer}>
        {printBanner ? (
          <TouchableOpacity
            style={[
              styles.printBanner,
              printBanner.type === 'error'
                ? styles.printBannerError
                : printBanner.type === 'warning'
                  ? styles.printBannerWarning
                  : styles.printBannerSuccess,
            ]}
            onPress={() => setPrintBanner(null)}
            activeOpacity={0.85}
          >
            <Text
              style={[
                styles.printBannerText,
                printBanner.type === 'error'
                  ? styles.printBannerErrorText
                  : printBanner.type === 'warning'
                    ? styles.printBannerWarningText
                    : styles.printBannerSuccessText,
              ]}
            >
              {printBanner.type === 'success' ? '✓ ' : '⚠ '}
              {printBanner.message}
            </Text>
            <Text style={styles.printBannerDismiss}>✕</Text>
          </TouchableOpacity>
        ) : null}

        <FlatList
          data={activeOrders}
          keyExtractor={item => item.id}
          renderItem={renderOrder}
          ListHeaderComponent={
            <>
              {renderPendingSection()}
              <Text style={styles.feedTitle}>⚡ Live Kitchen Orders</Text>
            </>
          }
          ListEmptyComponent={
            <View style={styles.centered}>
              <Text style={styles.emptyIcon}>🥢</Text>
              <Text style={styles.emptyDesc}>Kitchen is peaceful! No active orders.</Text>
            </View>
          }
          showsVerticalScrollIndicator={false}
        />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FEFBEF', paddingTop: Platform.OS === 'android' ? RNStatusBar.currentHeight : 0 },
  
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 15, backgroundColor: '#FEFBEF', borderBottomWidth: 1, borderBottomColor: '#f3f1e9' },
  brandContainer: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  brandLogo: { width: 40, height: 40 },
  brandTitle: { fontSize: 22, fontWeight: '900', color: '#1A0E00' },
  brandSubtitle: { fontSize: 11, fontWeight: '800', color: '#B82A2B', letterSpacing: 3 },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  printerPill: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#fff', borderWidth: 1, borderColor: '#e7d9b9', paddingVertical: 4, paddingHorizontal: 8, borderRadius: 12 },
  printerPillText: { color: '#1A0E00', fontSize: 12, fontWeight: '700' },
  printerDot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: '#22c55e' },
  liveBadge: { backgroundColor: 'rgba(34, 197, 94, 0.1)', paddingVertical: 4, paddingHorizontal: 8, borderRadius: 12 },
  liveBadgeText: { color: '#22c55e', fontSize: 12, fontWeight: '700' },

  sessionBar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 7, backgroundColor: '#faf5e4', borderBottomWidth: 1, borderBottomColor: '#eee6ce' },
  sessionEmail: { flex: 1, fontSize: 12, fontWeight: '700', color: '#64748b' },
  signOutBtn: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#fecaca', paddingVertical: 4, paddingHorizontal: 10, borderRadius: 8 },
  signOutBtnText: { fontSize: 11, fontWeight: '800', color: '#B82A2B' },

  printBanner: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 10, borderWidth: 1, marginBottom: 8, gap: 8 },
  printBannerError: { backgroundColor: '#fef2f2', borderColor: '#fecaca' },
  printBannerWarning: { backgroundColor: '#fffbeb', borderColor: '#fde68a' },
  printBannerSuccess: { backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' },
  printBannerText: { flex: 1, fontSize: 12, fontWeight: '700', lineHeight: 16 },
  printBannerErrorText: { color: '#b91c1c' },
  printBannerWarningText: { color: '#b45309' },
  printBannerSuccessText: { color: '#15803d' },
  printBannerDismiss: { fontSize: 13, fontWeight: '900', color: '#64748b' },

  navStrip: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 12, paddingVertical: 12, backgroundColor: '#fcfaf5' },
  navBtn: { flexBasis: '46%', flexGrow: 1, alignItems: 'center', backgroundColor: '#fff', paddingVertical: 10, paddingHorizontal: 8, borderRadius: 8, elevation: 1, borderLeftWidth: 4 },
  navBtnText: { fontSize: 13, fontWeight: '700', color: '#334155' },

  feedContainer: { flex: 1, paddingHorizontal: 14, paddingTop: 8, backgroundColor: '#fdfbf7' },
  feedTitle: { fontSize: 17, fontWeight: '800', color: '#1A0E00', marginBottom: 12, marginTop: 10 },

  // PENDING SECTION STYLES
  pendingContainer: { marginBottom: 15, marginTop: 5 },
  pendingSectionTitle: { fontSize: 16, fontWeight: '900', color: '#d97706', marginBottom: 10 },
  pendingCard: { backgroundColor: '#fffbeb', borderRadius: 12, marginBottom: 12, borderWidth: 2, borderColor: '#fcd34d', elevation: 3 },
  pendingHeader: { flexDirection: 'row', justifyContent: 'space-between', padding: 12, backgroundColor: '#fef3c7', borderBottomWidth: 1, borderBottomColor: '#fde68a', borderTopLeftRadius: 10, borderTopRightRadius: 10 },
  pendingTableText: { fontSize: 16, fontWeight: '900', color: '#b45309' },
  pendingTotalText: { fontSize: 16, fontWeight: '900', color: '#d97706' },
  actionRow: { flexDirection: 'row', gap: 10, padding: 12, borderTopWidth: 1, borderTopColor: '#fde68a' },
  acceptBtn: { flex: 1, backgroundColor: '#22c55e', paddingVertical: 12, borderRadius: 8, alignItems: 'center' },
  rejectBtn: { flex: 1, backgroundColor: '#ef4444', paddingVertical: 12, borderRadius: 8, alignItems: 'center' },
  actionBtnText: { color: '#fff', fontWeight: '900', fontSize: 15 },

  // ACTIVE SECTION STYLES
  orderCard: { backgroundColor: '#fff', borderRadius: 12, marginBottom: 15, borderWidth: 1, borderColor: '#f1eee6', elevation: 2 },
  orderCardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 12, backgroundColor: '#FCF9F2', borderBottomWidth: 1, borderBottomColor: '#f6f4ed' },
  orderCardHeaderLeft: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, paddingRight: 8, flexWrap: 'wrap' },
  tableIdText: { fontSize: 16, fontWeight: '900', color: '#1A0E00' },
  billNoPill: { backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 8 },
  billNoPillText: { fontSize: 11, fontWeight: '900', color: '#B82A2B' },
  totalText: { fontSize: 16, fontWeight: '900', color: '#22c55e' },
  
  itemsContainer: { padding: 12 },
  dishRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginVertical: 6 },
  dishName: { fontSize: 15, color: '#334155', fontWeight: '600' },
  dishQty: { fontWeight: '900', color: '#B82A2B' },
  typeBadgeText: { fontSize: 11, fontWeight: '800', marginTop: 4, letterSpacing: 0.5 },
  removeBtn: { padding: 5 },
  removeIcon: { fontSize: 14 },
  emptyItems: { color: '#94a3b8', fontStyle: 'italic', marginBottom: 10 },
  noteBox: { marginHorizontal: 12, marginBottom: 12, backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', borderLeftWidth: 4, borderLeftColor: '#B82A2B', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8 },
  noteLabel: { fontSize: 11, fontWeight: '900', color: '#B82A2B', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2 },
  noteText: { fontSize: 14, fontWeight: '700', color: '#1A0E00' },
  
  orderCardFooter: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: 10, borderTopWidth: 1, borderTopColor: '#f6f4ed' },
  printBtnGroup: { flexDirection: 'row', gap: 6 },
  printChipBtn: { backgroundColor: '#FEFBEF', borderWidth: 1, borderColor: '#e7d9b9', paddingVertical: 8, paddingHorizontal: 11, borderRadius: 8, minWidth: 66, alignItems: 'center', justifyContent: 'center' },
  printChipBtnDisabled: { opacity: 0.6 },
  printChipText: { color: '#1A0E00', fontSize: 12, fontWeight: '800' },
  serveBtn: { backgroundColor: '#B82A2B', paddingVertical: 10, paddingHorizontal: 14, borderRadius: 8 },
  serveBtnText: { color: '#fff', fontSize: 13, fontWeight: '800' },

  centered: { alignItems: 'center', marginTop: 40 },
  emptyIcon: { fontSize: 44, marginBottom: 12 },
  emptyDesc: { color: '#94a3b8', fontWeight: '600' }
});