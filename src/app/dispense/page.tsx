'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { cartFingerprint, createRequestKeyHolder } from '@/lib/client-request-key';
import { createCartTimer } from '@/lib/work-timing';
import { useAuth } from '@/components/auth-provider';
import { apiClient, BarcodePattern, Lot, Reagent } from '@/lib/api-client';
import { findMatchingReagentWithV2 } from '@/lib/barcode-parser';
import QRScanner from '@/components/lazy-qr-scanner';
import type { ScanOutcome } from '@/components/qr-scanner';
import ScanQueueList from '@/components/mobile/scan-queue-list';
import { reconcileCartWithLots } from '@/lib/dispense-lots';
import {
  addScanUnit,
  applyDispenseScan,
  scanSuccessMessage,
  formatDoneLabel,
  summarizeCart,
  todayInBangkok,
  undoScanUnit,
} from '@/lib/dispense-scan';
import FirstUseNotice from '@/components/first-use-notice';
import { formatFirstUseNotice } from '@/lib/new-lot-notice';
import { primeScanAudio } from '@/lib/scan-audio';
import { ErrorNotice } from '@/components/error-notice';
import { parseApiError, type ApiErrorInfo } from '@/lib/api-errors-client';
import {
  AlertTriangle,
  Camera,
  Trash2,
  Loader2,
  CheckCircle,
  X,
} from 'lucide-react';

interface CartItem {
  cartId: string;
  inventoryId: number;
  itemId: string;
  name: string;
  lotNo: string;
  qty: number;
  unit: string;
  maxQty: number;
  expDate: string;
  receivedOn: string;
  availableLots: Lot[];
}

interface LastScan {
  cartId: string;
  name: string;
  lotNo: string;
  expDate: string;
  unit: string;
  warnings: string[];
}

export default function DispensePage() {
  const { user, loading: authLoading } = useAuth();
  const [reagents, setReagents] = useState<Reagent[]>([]);
  const [patterns, setPatterns] = useState<BarcodePattern[]>([]);
  const [v2Patterns, setV2Patterns] = useState<import('@/lib/api-client').BarcodePatternV2Runtime[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<ApiErrorInfo | null>(null);
  const [submitError, setSubmitError] = useState<ApiErrorInfo | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [scanMode, setScanMode] = useState(false);
  const [search, setSearch] = useState('');
  const [vendorFilter, setVendorFilter] = useState('ALL');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'warn', msg: string } | null>(null);
  const [showResults, setShowResults] = useState(false);
  const [lastScan, setLastScan] = useState<LastScan | null>(null);
  const [firstUseNotice, setFirstUseNotice] = useState<string | null>(null);
  const cartIdRef = useRef(0);
  const cartRef = useRef<CartItem[]>([]);
  const submittingRef = useRef(false);
  // One key per confirm attempt: a retry of the same cart reuses it, so the server never changes stock twice.
  const requestKeyRef = useRef(createRequestKeyHolder());
  const workTimerRef = useRef(createCartTimer());
  useEffect(() => { workTimerRef.current.opened(); }, []);

  const formatThaiDate = (value?: string) => {
    if (!value) return '-';

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return value;
    }

    return date.toLocaleDateString('th-TH', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  };

  const createCartId = (itemId: string) => {
    cartIdRef.current += 1;
    return `${itemId}-${cartIdRef.current}`;
  };

  // Keep the ref in sync so scan handlers always work with the latest cart.
  const commitCart = (next: CartItem[]) => {
    cartRef.current = next;
    workTimerRef.current.cartChanged(next.length);
    setCart(next);
  };

  const loadLookupData = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [reagentsData, runtimeData] = await Promise.all([
        apiClient.getDashboard(),
        apiClient.getBarcodeRuntimePatterns()
      ]);
      setReagents(reagentsData);
      setPatterns(runtimeData.patterns);
      setV2Patterns(runtimeData.v2Patterns);
    } catch (err: unknown) {
      console.error(err);
      setLoadError(parseApiError(err, 'โหลดข้อมูลสำหรับค้นหาไม่สำเร็จ'));
    } finally {
      setLoading(false);
    }
  };

  // Silent refresh used before/after scanning; never touches loading or loadError.
  const refreshLookupSilently = async (): Promise<Reagent[] | null> => {
    try {
      const [reagentsData, runtimeData] = await Promise.all([
        apiClient.getDashboard(),
        apiClient.getBarcodeRuntimePatterns()
      ]);
      setReagents(reagentsData);
      setPatterns(runtimeData.patterns);
      setV2Patterns(runtimeData.v2Patterns);
      return reagentsData;
    } catch (err: unknown) {
      console.warn(err);
      return null;
    }
  };

  // Load reagents for lookup
  useEffect(() => {
    let active = true;

    const fetchInitialLookupData = async () => {
      if (authLoading) {
        return;
      }

      if (!user) {
        return;
      }

      try {
        const [reagentsData, runtimeData] = await Promise.all([
          apiClient.getDashboard(),
          apiClient.getBarcodeRuntimePatterns()
        ]);

        if (!active) {
          return;
        }

        setReagents(reagentsData);
        setPatterns(runtimeData.patterns);
        setV2Patterns(runtimeData.v2Patterns);
      } catch (err: unknown) {
        if (!active) {
          return;
        }

        console.error(err);
        setLoadError(parseApiError(err, 'โหลดข้อมูลสำหรับค้นหาไม่สำเร็จ'));
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };

    void fetchInitialLookupData();

    return () => {
      active = false;
    };
  }, [authLoading, user]);

  const addToCart = (match: Reagent, lotOverride?: string) => {
    const result = applyDispenseScan({
      cart: cartRef.current,
      match,
      ...(lotOverride !== undefined ? { lotOverride } : {}),
      today: todayInBangkok(new Date()),
      createCartId,
    });

    if (!result.ok) {
      setFeedback({ type: 'error', msg: result.text });
      return;
    }

    commitCart(result.cart);
    setSearch('');
    setShowResults(false);
    setFeedback({ type: 'success', msg: `เพิ่ม ${result.row.name} (ล็อต ${result.row.lotNo}) ลงตะกร้าแล้ว` });
    if (result.warnings.length > 0) {
      setFeedback({ type: 'warn', msg: result.warnings.map((warning) => warning.text).join(' · ') });
    }
  };

  const handleContinuousScan = (decodedText: string): ScanOutcome => {
    const { data, match, lookupValues } = findMatchingReagentWithV2(decodedText, patterns, v2Patterns, reagents, v2Patterns.length > 0);
    if (!data) {
      return { status: 'error', message: 'ไม่สามารถอ่าน QR/Barcode นี้ได้ กรุณาลองใหม่' };
    }

    if (!match) {
      const parsedId = data.gtin || data.rawString || '-';
      const parsedLot = data.lot === 'NEED_MANUAL_INPUT' ? '-' : data.lot;
      return { status: 'error', message: `ไม่พบข้อมูลในระบบ | รหัส: ${parsedId} | ล็อต: ${parsedLot} | คำค้น: ${lookupValues.join(', ') || '-'}` };
    }

    const result = applyDispenseScan({
      cart: cartRef.current,
      match,
      lotOverride: data.lot === 'NEED_MANUAL_INPUT' ? undefined : data.lot,
      today: todayInBangkok(new Date()),
      createCartId,
    });

    if (!result.ok) {
      return { status: 'error', message: result.text };
    }

    commitCart(result.cart);
    setLastScan({
      cartId: result.row.cartId,
      name: result.row.name,
      lotNo: result.row.lotNo,
      expDate: result.row.expDate,
      unit: result.row.unit,
      warnings: result.warnings.map((warning) => warning.text),
    });

    return {
      status: result.warnings.length > 0 ? 'warn' : 'ok',
      message: result.warnings.length > 0
        ? `${scanSuccessMessage(result.row)} · ${result.warnings[0].text}`
        : scanSuccessMessage(result.row),
    };
  };

  const filteredResults = useMemo(() => {
    if (!search.trim()) return [];
    return reagents.filter(r =>
      (vendorFilter === 'ALL' || r.vendor === vendorFilter) && (
        r.name.toLowerCase().includes(search.toLowerCase()) ||
        r.itemId.toLowerCase().includes(search.toLowerCase()) ||
        (r.qrCode || '').toLowerCase().includes(search.toLowerCase())
      )
    ).slice(0, 5);
  }, [search, reagents, vendorFilter]);

  const vendorOptions = useMemo(
    () => Array.from(new Set(reagents.map(r => r.vendor).filter((vendor): vendor is string => Boolean(vendor)))).sort(),
    [reagents],
  );

  const handleManualAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (filteredResults.length === 1) {
      addToCart(filteredResults[0]);
      return;
    }

    const outcome = handleContinuousScan(search);
    if (outcome.status === 'error') {
      setFeedback({ type: 'error', msg: outcome.message ?? 'ไม่สามารถอ่าน QR/Barcode นี้ได้ กรุณาลองใหม่' });
      return;
    }

    setSearch('');
    setShowResults(false);
    if (outcome.status === 'warn') {
      setFeedback({ type: 'warn', msg: outcome.message ?? 'เพิ่มรายการลงตะกร้าแล้ว' });
      return;
    }
    setFeedback({ type: 'success', msg: outcome.message ?? 'เพิ่มรายการลงตะกร้าแล้ว' });
  };

  const removeFromCart = (cartId: string) => {
    commitCart(cartRef.current.filter(item => item.cartId !== cartId));
  };

  const updateQty = (cartId: string, newQty: string) => {
    const val = parseInt(newQty) || 0;
    commitCart(cartRef.current.map((item) => {
      if (item.cartId === cartId) {
        const finalQty = Math.min(val, item.maxQty);
        return { ...item, qty: finalQty };
      }
      return item;
    }));
  };

  const updateLotSelection = (cartId: string, selectedInventoryId: string) => {
    const prev = cartRef.current;
    const currentItem = prev.find(item => item.cartId === cartId);
    if (!currentItem) return;

    const selectedLot = currentItem.availableLots.find(lot => String(lot.inventoryId) === selectedInventoryId);
    if (!selectedLot) return;

    const duplicateItem = prev.find(item =>
      item.cartId !== cartId &&
      item.inventoryId === selectedLot.inventoryId
    );

    if (duplicateItem) {
      commitCart(
        prev
          .filter(item => item.cartId !== cartId)
          .map(item => item.cartId === duplicateItem.cartId
            ? {
                ...item,
                qty: Math.min(item.qty + currentItem.qty, item.maxQty)
              }
            : item
          )
      );
      return;
    }

    commitCart(prev.map(item => {
      if (item.cartId !== cartId) return item;

      return {
        ...item,
        inventoryId: selectedLot.inventoryId,
        lotNo: selectedLot.lotNo,
        expDate: selectedLot.expDate,
        receivedOn: selectedLot.receivedOn,
        maxQty: selectedLot.qty,
        qty: Math.min(item.qty, selectedLot.qty)
      };
    }));
  };

  // Drops one unit of a scanned row (the "−" button in the scan list).

  // Adds one unit of a scanned row (the "+1" button): same-lot bottles share one barcode.
  const incrementScanRow = (cartId: string) => {
    const result = addScanUnit(cartRef.current, cartId);
    if (!result.ok) return;
    commitCart(result.cart);
    setLastScan((current) => (current?.cartId === cartId ? current : {
      cartId: result.row.cartId,
      name: result.row.name,
      lotNo: result.row.lotNo,
      expDate: result.row.expDate,
      unit: result.row.unit,
      warnings: [],
    }));
  };
  const decrementScanRow = (cartId: string) => {
    const nextCart = undoScanUnit(cartRef.current, cartId);
    commitCart(nextCart);
    if (!nextCart.some((item) => item.cartId === cartId)) {
      setLastScan((current) => (current?.cartId === cartId ? null : current));
    }
  };

  const handleSubmit = async () => {
    if (submittingRef.current) {
      return;
    }
    submittingRef.current = true;

    // Snapshot the quantities being sent so rows added during the request survive.
    const validItems = cartRef.current.filter(item => item.qty > 0);
    const submittedQty = new Map(validItems.map((item) => [item.cartId, item.qty] as const));

    try {
      if (validItems.length === 0) {
        setFeedback({ type: 'error', msg: 'กรุณาระบุจำนวนที่ต้องการเบิก (ต้องมากกว่า 0)' });
        return;
      }

      setSubmitting(true);
      setSubmitError(null);
      const dispenseResult = await apiClient.dispenseBatch(validItems, requestKeyRef.current.keyFor(cartFingerprint('dispense', validItems)), workTimerRef.current.timing());
      requestKeyRef.current.reset();
      setFirstUseNotice(formatFirstUseNotice(dispenseResult.firstUseLots ?? []));

      commitCart(
        cartRef.current
          .map((item) => {
            const sent = submittedQty.get(item.cartId);
            if (sent === undefined) {
              return item;
            }
            const remaining = item.qty - sent;
            return remaining > 0 ? { ...item, qty: remaining } : null;
          })
          .filter((item): item is CartItem => item !== null)
      );
      // After the cart is written, so rows that stay do not start the clock by themselves.
      workTimerRef.current.finished();
      setLastScan(null);

      setFeedback({ type: 'success', msg: 'บันทึกรายการเบิกจ่ายเรียบร้อยแล้ว' });
      await loadLookupData();
    } catch (err: unknown) {
      setFeedback(null);
      setSubmitError(parseApiError(err, 'บันทึกรายการไม่สำเร็จ'));
    } finally {
      setSubmitting(false);
      submittingRef.current = false;
    }
  };

  // Reload stock without a page spinner, then re-check queued rows against it (caps shrink, emptied lots drop to 0).
  const refreshAndReconcile = async () => {
    const freshReagents = await refreshLookupSilently();
    if (!freshReagents) return;

    const lotsByItem = new Map<string, Lot[]>(
      freshReagents.map((reagent) => [reagent.itemId, reagent.lots] as const)
    );
    const { cart: reconciledCart, notes } = reconcileCartWithLots(cartRef.current, lotsByItem);

    if (reconciledCart.some((row, index) => row !== cartRef.current[index])) {
      commitCart(reconciledCart);
    }
    if (notes.length > 0) {
      setFeedback({ type: 'warn', msg: notes.join(' · ') });
    }
  };

  const openScanner = () => {
    // Must run inside the click gesture to unlock audio on iOS.
    primeScanAudio();
    setLastScan(null);
    setScanMode(true);
    void refreshAndReconcile();
  };

  const finishScanning = () => {
    setScanMode(false);
    void refreshAndReconcile();
  };

  if (authLoading || (user && loading)) {
    return (
      <div className="flex flex-col items-center justify-center h-96 gap-4">
        <Loader2 className="animate-spin text-red-600" size={48} />
        <p className="text-gray-500 animate-pulse">กำลังโหลดข้อมูลสต๊อก...</p>
      </div>
    );
  }

  if (!user) {
    return null;
  }

  const totalQty = cart.reduce((sum, item) => sum + (item.qty > 0 ? item.qty : 0), 0);
  const fieldClass = 'min-h-[38px] w-full rounded-[10px] border border-line bg-white px-3 py-[7px] text-sm text-ink outline-none focus:border-gray-400 focus:ring-4 focus:ring-gray-400/10';
  const cellClass = 'border-b border-line px-3.5 py-3 align-middle text-sm';
  const headClass = 'bg-ground px-3.5 py-2.5 text-left text-[13px] font-medium text-gray-600';
  // FEFO suggestion = the lot that expires first among lots that have not expired yet.
  const fefoLotId = (item: CartItem) => {
    const usable = item.availableLots
      .filter((lot) => new Date(lot.expDate) >= new Date())
      .sort((a, b) => new Date(a.expDate).getTime() - new Date(b.expDate).getTime());
    return usable[0]?.inventoryId;
  };

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-24">
      {/* Header */}
      <div>
        <h1 className="text-[32px] leading-tight font-medium text-ink">เบิกไปหน้างาน</h1>
        <p className="mt-1.5 text-[15px] text-gray-600">ตัดสต๊อกด้วยระบบ FEFO (แนะนำ Lot ที่หมดอายุก่อนอัตโนมัติ)</p>
      </div>

      <ErrorNotice error={loadError} onRetry={() => void loadLookupData()} />

      <div className="grid items-start gap-6 lg:grid-cols-[340px_minmax(0,1fr)]">
        {/* Action Area */}
        <section aria-labelledby="dispense-scan-heading" className="flex min-w-0 flex-col gap-3.5 rounded-2xl border border-line bg-white p-5">
          <h2 id="dispense-scan-heading" className="text-lg font-medium">สแกน / ค้นหา</h2>
          <button
            type="button"
            onClick={openScanner}
            className="inline-flex items-center justify-center gap-2 rounded-[10px] border border-ink bg-ink px-[18px] py-4 text-base font-medium text-white transition hover:bg-black active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-800"
          >
            <Camera size={20} />
            เปิดกล้องแสกนเพื่อเบิก
          </button>

          <select
            aria-label="กรองตามบริษัท (Vendor)"
            value={vendorFilter}
            onChange={(e) => setVendorFilter(e.target.value)}
            className="min-h-[38px] w-full cursor-pointer rounded-[10px] border border-line bg-white px-3 py-[7px] text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-400"
          >
            <option value="ALL">ทุกบริษัท (Vendor)</option>
            {vendorOptions.map((vendor) => <option key={vendor} value={vendor}>{vendor}</option>)}
          </select>

          <form onSubmit={handleManualAdd} className="flex gap-2">
            <div className="relative flex-1">
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setShowResults(true);
                }}
                onFocus={() => setShowResults(true)}
                placeholder="รหัสน้ำยา หรือ บาร์โค้ด..."
                aria-label="รหัสน้ำยา หรือ บาร์โค้ด"
                className={fieldClass}
              />

              {/* Autocomplete Results */}
              {showResults && filteredResults.length > 0 && (
                <div className="absolute z-10 mt-2 w-full overflow-hidden rounded-xl border border-line bg-white shadow-lg">
                  {filteredResults.map(item => (
                    <button
                      key={item.itemId}
                      type="button"
                      onClick={() => addToCart(item)}
                      className="flex w-full items-center gap-2.5 border-b border-line px-3.5 py-2.5 text-left last:border-none hover:bg-[#fafafa]"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{item.name}</span>
                        <span className="block text-xs text-gray-600">รหัส: {item.itemId}</span>
                      </span>
                      <span className="inline-flex items-center whitespace-nowrap rounded-full bg-gray-200 px-2.5 py-[3px] text-xs font-medium">คงเหลือ: {item.quantity}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Click away listener */}
              {showResults && (
                <div
                  className="fixed inset-0 z-0"
                  onClick={() => setShowResults(false)}
                />
              )}
            </div>
            <button type="submit" className="relative z-10 inline-flex items-center rounded-[10px] border border-line bg-white px-4 py-[9px] text-sm font-medium text-ink transition hover:bg-gray-50">
              ค้นหา
            </button>
          </form>

          {/* Feedback */}
          {firstUseNotice && <FirstUseNotice message={firstUseNotice} onDismiss={() => setFirstUseNotice(null)} />}

          {feedback && (
            <div role="status" className={`flex items-start gap-3 rounded-xl px-3.5 py-3 text-sm font-medium ${feedback.type === 'success' ? 'bg-ok-bg text-ok' : feedback.type === 'warn' ? 'border border-warn/25 bg-warn-bg text-warn' : 'bg-crit-bg text-crit'}`}>
              {feedback.type === 'warn' && (
                <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
              )}
              <span className="flex-1">{feedback.msg}</span>
              <button type="button" onClick={() => setFeedback(null)} aria-label="ปิดข้อความ" className="opacity-70 hover:opacity-100"><X size={16} /></button>
            </div>
          )}
          <ErrorNotice error={submitError} onDismiss={() => setSubmitError(null)} />
        </section>

        {/* Cart Area */}
        <section aria-labelledby="dispense-cart-heading" className="min-w-0 rounded-2xl border border-line bg-white p-5">
          <div className="mb-3 flex items-center">
            <h2 id="dispense-cart-heading" className="mr-auto text-lg font-medium">
              รายการเตรียมเบิก
              <span className="ml-1 inline-flex items-center rounded-full bg-gray-200 px-2.5 py-[3px] text-xs font-medium">{cart.length}</span>
            </h2>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] border-separate border-spacing-0 text-left">
              <caption className="sr-only">รายการเตรียมเบิก</caption>
              <thead>
                <tr>
                  <th scope="col" className={`${headClass} rounded-l-[10px]`}>รายการ</th>
                  <th scope="col" className={`${headClass} w-[300px]`}>ล็อต</th>
                  <th scope="col" className={`${headClass} w-[90px]`}>จำนวน</th>
                  <th scope="col" className={`${headClass} w-11 rounded-r-[10px]`}><span className="sr-only">ลบ</span></th>
                </tr>
              </thead>
              <tbody>
                {cart.map((item) => (
                  <tr key={item.cartId}>
                    <td className={cellClass}>
                      <div className="font-medium">{item.name}</div>
                      <div className="text-xs text-gray-600">
                        หมดอายุ: {new Date(item.expDate).toLocaleDateString('th-TH')} · คงเหลือในล็อต: {item.maxQty} {item.unit}
                      </div>
                    </td>
                    <td className={cellClass}>
                      <select
                        value={String(item.inventoryId)}
                        onChange={(e) => updateLotSelection(item.cartId, e.target.value)}
                        aria-label={`ล็อตของ ${item.name}`}
                        className={fieldClass}
                      >
                        {item.availableLots.map((lot) => (
                          <option key={lot.inventoryId} value={String(lot.inventoryId)}>
                            {`${lot.lotNo} | EXP ${formatThaiDate(lot.expDate)} | รับเข้า ${formatThaiDate(lot.receivedOn)}`}
                          </option>
                        ))}
                      </select>
                      {fefoLotId(item) === item.inventoryId && (
                        <div className="mt-0.5 text-[11px] font-medium text-ok">FEFO แนะนำ</div>
                      )}
                    </td>
                    <td className={cellClass}>
                      <input
                        type="number"
                        min="0"
                        value={item.qty}
                        max={item.maxQty}
                        onChange={(e) => updateQty(item.cartId, e.target.value)}
                        aria-label={`จำนวน (${item.unit}) ของ ${item.name}`}
                        className={`${fieldClass} font-semibold`}
                      />
                      <div className="text-[11px] text-gray-600">{item.unit}</div>
                    </td>
                    <td className={cellClass}>
                      <button
                        type="button"
                        onClick={() => removeFromCart(item.cartId)}
                        aria-label={`ลบ ${item.name}`}
                        className="inline-flex rounded-[10px] px-2 py-1.5 text-gray-700 hover:bg-gray-100 hover:text-crit"
                      >
                        <Trash2 size={16} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {cart.length === 0 && (
            <div className="mt-3 rounded-xl border-[1.5px] border-dashed border-line px-3.5 py-12">
              <p className="text-[17px] font-medium">ยังไม่มีรายการเบิก</p>
              <p className="text-sm text-gray-600">แสกนบาร์โค้ดเพื่อเลือก Lot อัตโนมัติ</p>
            </div>
          )}

          <div className="mt-[18px] flex flex-wrap items-center gap-x-7 gap-y-3 rounded-xl bg-[#fafafa] px-4 py-3.5">
            <div>
              <div className="text-xs text-gray-600">รายการ</div>
              <div className="text-2xl font-medium">{cart.length}</div>
            </div>
            <div>
              <div className="text-xs text-gray-600">จำนวนรวม</div>
              <div className="text-2xl font-medium">{totalQty}</div>
            </div>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={submitting || cart.length === 0}
              className="ml-auto inline-flex items-center gap-2 rounded-[10px] border border-ink bg-ink px-5 py-3 text-sm font-medium text-white transition hover:bg-black active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? <Loader2 className="animate-spin" size={18} /> : <CheckCircle size={18} />}
              ยืนยันการเบิกจ่าย {cart.length} รายการ
            </button>
          </div>
        </section>
      </div>

      {scanMode && (
        <QRScanner
          continuous
          onScan={handleContinuousScan}
          onClose={finishScanning}
          footer={
            <ScanQueueList
              rows={cart.filter((item) => item.qty > 0)}
              highlightCartId={lastScan?.cartId ?? null}
              highlightWarnings={lastScan?.warnings ?? []}
              onDecrement={decrementScanRow}
              onIncrement={incrementScanRow}
            />
          }
          doneLabel={formatDoneLabel(summarizeCart(cart))}
        />
      )}
    </div>
  );
}
