'use client';

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { cartFingerprint, createRequestKeyHolder } from '@/lib/client-request-key';
import { createCartTimer } from '@/lib/work-timing';
import Link from 'next/link';
import Modal from '@/components/modal';
import QtyStepper from '@/components/mobile/qty-stepper';
import ScanResultSheet, { LastAddedItem } from '@/components/mobile/scan-result-sheet';
import FirstUseNotice from '@/components/first-use-notice';
import { formatFirstUseNotice, type NewLotNotice } from '@/lib/new-lot-notice';
import ScanQueueList from '@/components/mobile/scan-queue-list';
import { BarcodePattern, BarcodePatternV2Runtime, Lot, Reagent } from '@/lib/api-client';
import { findMatchingReagentWithV2 } from '@/lib/barcode-parser';
import { addScanUnit,
  applyDispenseScan,
  scanSuccessMessage, formatDoneLabel, summarizeCart, todayInBangkok, undoScanUnit } from '@/lib/dispense-scan';
import { reconcileCartWithLots } from '@/lib/dispense-lots';
import { primeScanAudio } from '@/lib/scan-audio';
import { formatThaiDate } from '@/lib/thai-date';
import QRScanner from '@/components/lazy-qr-scanner';
import type { ScanOutcome } from '@/components/qr-scanner';
import {
  ArrowLeft,
  Camera,
  CheckCircle,
  HandHelping,
  Info,
  Loader2,
  PackagePlus,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';

type WorkflowMode = 'receive' | 'dispense';

interface MobileStockWorkflowProps {
  mode: WorkflowMode;
  deepLinkCode?: string;
  deepLinkLot?: string;
  lineApprover?: { username: string; name: string; role: string } | null;
  lineIdToken?: string;
}

interface MobileCartItem {
  cartId: string;
  inventoryId?: number;
  itemId: string;
  name: string;
  lotNo: string;
  qty: number;
  unit: string;
  expDate: string;
  receivedOn?: string;
  maxQty?: number;
  availableLots?: Lot[];
}

interface MobileLookupResponse {
  reagents: Reagent[];
  patterns: BarcodePattern[];
  v2Patterns: BarcodePatternV2Runtime[];
}

interface LastScanItem {
  cartId: string;
  name: string;
  lotNo: string;
  expDate: string;
  unit: string;
  warnings: string[];
}

const createCartId = (itemId: string) => `${itemId}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

const fieldClass =
  'h-12 w-full rounded-xl border border-line bg-white px-3.5 text-sm outline-none focus:border-ink focus:ring-2 focus:ring-ink/10';

export default function MobileStockWorkflow({ mode, lineApprover, lineIdToken }: MobileStockWorkflowProps) {
  const [reagents, setReagents] = useState<Reagent[]>([]);
  const [patterns, setPatterns] = useState<BarcodePattern[]>([]);
  const [v2Patterns, setV2Patterns] = useState<BarcodePatternV2Runtime[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [scanMode, setScanMode] = useState(false);
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<MobileCartItem[]>([]);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'warn'; msg: string } | null>(null);
  const [lastAdded, setLastAdded] = useState<LastAddedItem | null>(null);
  const [lastScan, setLastScan] = useState<LastScanItem | null>(null);
  const [firstUseNotice, setFirstUseNotice] = useState<string | null>(null);
  const [showResults, setShowResults] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [approverUsername, setApproverUsername] = useState('');
  const [approverPin, setApproverPin] = useState('');
  const [confirmError, setConfirmError] = useState('');
  // Latest cart for the add helpers, which run from a memoised scan callback and must not re-create it.
  const cartRef = useRef<MobileCartItem[]>([]);
  // Guards against double-tapping submit while the request is in flight.
  const submittingRef = useRef(false);
  // One key per confirm attempt: a retry of the same cart reuses it, so the server never changes stock twice.
  const requestKeyRef = useRef(createRequestKeyHolder());
  const workTimerRef = useRef(createCartTimer());
  useEffect(() => { workTimerRef.current.opened(); }, []);

  const isReceive = mode === 'receive';

  // Single write path for the cart: the ref is updated synchronously so back-to-back scans never read a stale cart.
  const commitCart = useCallback((next: MobileCartItem[]) => {
    cartRef.current = next;
    workTimerRef.current.cartChanged(next.length);
    setCart(next);
  }, []);

  const updateCart = useCallback((update: (prev: MobileCartItem[]) => MobileCartItem[]) => {
    commitCart(update(cartRef.current));
  }, [commitCart]);

  const loadLookupData = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const response = await fetch('/api/mobile/lookup');
      if (response.status === 401) {
        window.location.assign('/login');
        return;
      }
      const data = await response.json() as MobileLookupResponse & { error?: string };

      if (!response.ok) {
        throw new Error(data.error || 'ไม่สามารถโหลดข้อมูลหน้า mobile ได้');
      }

      setReagents(data.reagents);
      setPatterns(data.patterns);
      setV2Patterns(data.v2Patterns || []);
    } catch (err: unknown) {
      console.error(err);
      const error = err as { message?: string };
      setLoadError(error.message || 'ไม่สามารถโหลดข้อมูลหน้า mobile ได้');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(loadLookupData);
  }, [loadLookupData]);

  // Refresh stock data in the background without touching the page-level loading/error state.
  const refreshLookupSilently = useCallback(async (): Promise<Reagent[] | null> => {
    try {
      const response = await fetch('/api/mobile/lookup');
      if (response.status === 401) {
        window.location.assign('/login');
        return null;
      }
      const data = await response.json() as MobileLookupResponse & { error?: string };

      if (!response.ok) {
        throw new Error(data.error || 'ไม่สามารถโหลดข้อมูลหน้า mobile ได้');
      }

      setReagents(data.reagents);
      setPatterns(data.patterns);
      setV2Patterns(data.v2Patterns || []);
      return data.reagents;
    } catch (err: unknown) {
      console.warn(err);
      return null;
    }
  }, []);

  // Reload stock without a page spinner, then re-check queued rows against it (caps shrink, emptied lots drop to 0).
  const refreshAndReconcile = useCallback(async () => {
    const fresh = await refreshLookupSilently();
    if (!fresh || isReceive) return;

    const lotsByItem = new Map<string, Lot[]>(
      fresh.map((reagent): [string, Lot[]] => [reagent.itemId, reagent.lots])
    );
    const { cart: reconciledCart, notes } = reconcileCartWithLots(cartRef.current, lotsByItem);

    if (reconciledCart.some((row, index) => row !== cartRef.current[index])) {
      commitCart(reconciledCart);
    }
    if (notes.length > 0) {
      setFeedback({ type: 'warn', msg: notes.join(' · ') });
    }
  }, [commitCart, isReceive, refreshLookupSilently]);

  const filteredResults = useMemo(() => {
    if (!search.trim()) return [];
    return reagents
      .filter((reagent) =>
        reagent.name.toLowerCase().includes(search.toLowerCase()) ||
        reagent.itemId.toLowerCase().includes(search.toLowerCase()) ||
        (reagent.qrCode || '').toLowerCase().includes(search.toLowerCase())
      )
      .slice(0, 6);
  }, [search, reagents]);

  const addReceiveItem = useCallback((match: Reagent, lotNo: string = '', expDate: string = '') => {
    const newItem: MobileCartItem = {
      cartId: createCartId(match.itemId),
      itemId: match.itemId,
      name: match.name,
      lotNo,
      expDate,
      qty: 1,
      unit: match.unit,
    };

    const existing = cartRef.current.find((item) => item.itemId === newItem.itemId && item.lotNo === newItem.lotNo);

    updateCart((prev) => {
      const current = prev.find((item) => item.itemId === newItem.itemId && item.lotNo === newItem.lotNo);
      if (current) {
        return prev.map((item) => (item.cartId === current.cartId ? { ...item, qty: item.qty + 1 } : item));
      }
      return [newItem, ...prev];
    });

    setFeedback(null);
    setLastAdded({
      cartId: existing?.cartId ?? newItem.cartId,
      name: match.name,
      lotNo,
      expDate,
      unit: match.unit,
      incremented: true,
    });
  }, [updateCart]);

  const addDispenseItem = useCallback((match: Reagent, lotOverride?: string) => {
    const result = applyDispenseScan({
      cart: cartRef.current,
      match,
      lotOverride,
      today: todayInBangkok(new Date()),
      createCartId,
    });

    if (!result.ok) {
      setLastAdded(null);
      setFeedback({ type: 'error', msg: result.text });
      return;
    }

    const previousQty = cartRef.current.find((item) => item.cartId === result.row.cartId)?.qty ?? 0;
    commitCart(result.cart);
    setLastAdded({
      cartId: result.row.cartId,
      name: result.row.name,
      lotNo: result.row.lotNo,
      expDate: result.row.expDate,
      unit: result.row.unit,
      incremented: result.isNewRow || result.row.qty > previousQty,
    });

    if (result.warnings.length > 0) {
      setFeedback({ type: 'warn', msg: result.warnings.map((warning) => warning.text).join(' · ') });
    } else {
      setFeedback(null);
    }
  }, [commitCart]);

  const addToCart = useCallback(
    (match: Reagent, lotNo?: string, expDate?: string) => {
      if (isReceive) {
        addReceiveItem(match, lotNo || '', expDate || '');
      } else {
        addDispenseItem(match, lotNo);
      }

      setSearch('');
      setShowResults(false);
    },
    [isReceive, addReceiveItem, addDispenseItem]
  );

  const handleScan = useCallback(
    (decodedText: string) => {
      const { data, match, lookupValues } = findMatchingReagentWithV2(decodedText, patterns, v2Patterns, reagents, v2Patterns.length > 0);
      if (!data) {
        setLastAdded(null);
        setFeedback({ type: 'error', msg: 'ไม่สามารถอ่านบาร์โค้ดนี้ได้' });
        setScanMode(false);
        return;
      }

      if (!match) {
        const parsedId = data.gtin || data.rawString || '-';
        const parsedLot = data.lot === 'NEED_MANUAL_INPUT' ? '-' : data.lot;
        setLastAdded(null);
        setFeedback({
          type: 'error',
          msg: `ไม่พบข้อมูลน้ำยาในระบบ | รหัส: ${parsedId} | ล็อต: ${parsedLot} | คำค้น: ${lookupValues.join(', ') || '-'}`,
        });
        setScanMode(false);
        return;
      }

      addToCart(
        match,
        data.lot === 'NEED_MANUAL_INPUT' ? '' : data.lot,
        data.expDate === 'NEED_MANUAL_INPUT' ? '' : data.expDate
      );
      setScanMode(false);
    },
    [addToCart, patterns, reagents, v2Patterns]
  );

  // Continuous dispense scanning: never closes the scanner, reports the outcome to the camera UI.
  const handleContinuousScan = useCallback(
    (decodedText: string): ScanOutcome => {
      const { data, match, lookupValues } = findMatchingReagentWithV2(decodedText, patterns, v2Patterns, reagents, v2Patterns.length > 0);
      if (!data) {
        return { status: 'error', message: 'ไม่สามารถอ่านบาร์โค้ดนี้ได้' };
      }

      if (!match) {
        const parsedId = data.gtin || data.rawString || '-';
        const parsedLot = data.lot === 'NEED_MANUAL_INPUT' ? '-' : data.lot;
        return {
          status: 'error',
          message: `ไม่พบข้อมูลน้ำยาในระบบ | รหัส: ${parsedId} | ล็อต: ${parsedLot} | คำค้น: ${lookupValues.join(', ') || '-'}`,
        };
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
    },
    [commitCart, patterns, reagents, v2Patterns]
  );

  const handleManualAdd = (event: React.FormEvent) => {
    event.preventDefault();
    if (filteredResults.length === 1) {
      addToCart(filteredResults[0]);
    } else {
      handleScan(search);
    }
  };

  const removeFromCart = (cartId: string) => {
    updateCart((prev) => prev.filter((item) => item.cartId !== cartId));
  };

  const undoLastAdded = () => {
    if (!lastAdded) return;
    const { cartId } = lastAdded;
    updateCart((prev) => {
      const item = prev.find((entry) => entry.cartId === cartId);
      if (!item) return prev;
      if (item.qty <= 1) return prev.filter((entry) => entry.cartId !== cartId);
      return prev.map((entry) => (entry.cartId === cartId ? { ...entry, qty: entry.qty - 1 } : entry));
    });
    setLastAdded(null);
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

  // Prime audio inside the click stack, reset per-session scan state, then refresh stock silently.
  const openDispenseScanner = () => {
    primeScanAudio();
    setLastAdded(null);
    setLastScan(null);
    setScanMode(true);
    void refreshAndReconcile();
  };

  const scanNext = () => {
    setLastAdded(null);
    setFeedback(null);
    if (isReceive) {
      setScanMode(true);
      return;
    }
    void openDispenseScanner();
  };

  const finishScanning = useCallback(() => {
    setScanMode(false);
    void refreshAndReconcile();
  }, [refreshAndReconcile]);

  const updateQty = (cartId: string, newQty: string) => {
    const parsedQty = parseInt(newQty, 10) || 0;
    updateCart((prev) =>
      prev.map((item) => {
        if (item.cartId !== cartId) return item;
        const limitedQty = isReceive ? parsedQty : Math.min(parsedQty, item.maxQty || parsedQty);
        return { ...item, qty: limitedQty };
      })
    );
  };

  const updateReceiveField = (cartId: string, field: 'lotNo' | 'expDate', value: string) => {
    updateCart((prev) => prev.map((item) => (item.cartId === cartId ? { ...item, [field]: value } : item)));
  };

  const updateDispenseLot = (cartId: string, selectedInventoryId: string) => {
    updateCart((prev) => {
      const currentItem = prev.find((item) => item.cartId === cartId);
      if (!currentItem?.availableLots) return prev;

      const selectedLot = currentItem.availableLots.find((lot) => String(lot.inventoryId) === selectedInventoryId);
      if (!selectedLot) return prev;

      const duplicateItem = prev.find(
        (item) =>
          item.cartId !== cartId &&
          item.inventoryId === selectedLot.inventoryId
      );

      if (duplicateItem) {
        return prev
          .filter((item) => item.cartId !== cartId)
          .map((item) =>
            item.cartId === duplicateItem.cartId
              ? { ...item, qty: Math.min(item.qty + currentItem.qty, item.maxQty || item.qty + currentItem.qty) }
              : item
          );
      }

      return prev.map((item) =>
        item.cartId === cartId
          ? {
              ...item,
              inventoryId: selectedLot.inventoryId,
              lotNo: selectedLot.lotNo,
              expDate: selectedLot.expDate,
              receivedOn: selectedLot.receivedOn,
              maxQty: selectedLot.qty,
              qty: Math.min(item.qty, selectedLot.qty),
            }
          : item
      );
    });
  };

  const openConfirm = () => {
    const validItems = cart.filter((item) => item.qty > 0);
    if (validItems.length === 0) {
      setFeedback({ type: 'error', msg: 'กรุณาระบุจำนวนที่มากกว่า 0' });
      return;
    }

    setLastAdded(null);
    setConfirmError('');
    setConfirmOpen(true);
  };

  const handleSubmit = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;

    try {
      const validItems = cart.filter((item) => item.qty > 0);

      if (validItems.length === 0) {
        setConfirmError('กรุณาระบุจำนวนที่มากกว่า 0');
        return;
      }

      if (!lineIdToken && (!approverUsername.trim() || !approverPin.trim())) {
        setConfirmError('กรุณากรอกชื่อผู้ใช้และ PIN');
        return;
      }

      setSubmitting(true);
      setConfirmError('');

      try {
        const response = await fetch('/api/mobile/confirm', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode,
            username: approverUsername.trim(),
            pin: approverPin.trim(),
            lineIdToken,
            batchItems: validItems,
            clientRequestId: requestKeyRef.current.keyFor(cartFingerprint(mode, validItems)),
            timing: isReceive ? undefined : workTimerRef.current.timing(),
          }),
        });

        const result = await response.json() as { error?: string; approver?: { name: string; role: string }; firstUseLots?: NewLotNotice[] };
        if (!response.ok) {
          throw new Error(result.error || 'ส่งรายการไม่สำเร็จ');
        }
        requestKeyRef.current.reset();

        setFeedback({
          type: 'success',
          msg: isReceive
            ? `รับเข้า ${validItems.length} รายการเรียบร้อย อนุมัติโดย ${result.approver?.name || approverUsername}`
            : `เบิกจ่าย ${validItems.length} รายการเรียบร้อย อนุมัติโดย ${result.approver?.name || lineApprover?.name || approverUsername}`,
        });

        setFirstUseNotice(isReceive ? null : formatFirstUseNotice(result.firstUseLots ?? []));

        if (isReceive) {
          commitCart([]);
        } else {
          // Only remove the units that were actually submitted; keep anything scanned meanwhile.
          const sentQty = new Map<string, number>(validItems.map((item) => [item.cartId, item.qty]));
          const remaining = cartRef.current
            .map((item) => {
              const sent = sentQty.get(item.cartId);
              return sent === undefined ? item : { ...item, qty: item.qty - sent };
            })
            .filter((item) => item.qty > 0);
          commitCart(remaining);
          setLastScan(null);
        }

        // After the cart is written, so rows that stay do not start the clock by themselves.
        workTimerRef.current.finished();
        setLastAdded(null);
        setApproverPin('');
        setConfirmOpen(false);
        await loadLookupData();
      } catch (err: unknown) {
        const error = err as { message?: string };
        setConfirmError(error.message || 'ส่งรายการไม่สำเร็จ');
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const pageTitle = isReceive ? 'รับเข้าบนมือถือ' : 'เบิกจ่ายบนมือถือ';
  const totalUnits = cart.reduce((sum, item) => sum + (item.qty > 0 ? item.qty : 0), 0);
  const sheetQty = lastAdded ? cart.find((item) => item.cartId === lastAdded.cartId)?.qty : undefined;

  if (loading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-ground px-6">
        <Loader2 className="animate-spin text-ink" size={40} />
        <p className="text-sm text-ink-muted">กำลังโหลดหน้าการทำงานบนมือถือ...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-ground text-ink">
      <div className="mx-auto max-w-md space-y-3.5 px-[18px] pb-44">
        <div className="sticky top-0 z-20 -mx-[18px] space-y-3 bg-ground/95 px-[18px] pb-2 pt-3 backdrop-blur">
          <div className="flex items-center gap-3">
            <Link href="/mobile" aria-label="กลับหน้าหลัก" className="flex size-11 shrink-0 items-center justify-center rounded-full border border-line bg-white text-ink!">
              <ArrowLeft size={20} />
            </Link>
            <div>
              <p className="text-xs tracking-[0.1em] text-ink-muted">สแกนก่อน</p>
              <h1 className="text-xl font-semibold">{pageTitle}</h1>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5 rounded-2xl border border-line bg-white p-1">
            <Link
              href="/mobile/receive"
              aria-current={isReceive ? 'page' : undefined}
              className={`flex h-11 items-center justify-center rounded-xl text-sm font-medium ${isReceive ? 'bg-ink text-white!' : 'text-ink-muted!'}`}
            >
              รับเข้า
            </Link>
            <Link
              href="/mobile/dispense"
              aria-current={!isReceive ? 'page' : undefined}
              className={`flex h-11 items-center justify-center rounded-xl text-sm font-medium ${!isReceive ? 'bg-ink text-white!' : 'text-ink-muted!'}`}
            >
              เบิกจ่าย
            </Link>
          </div>
        </div>

        {firstUseNotice && <FirstUseNotice message={firstUseNotice} onDismiss={() => setFirstUseNotice(null)} />}

        {feedback && (
          <div
            role={feedback.type === 'error' ? 'alert' : 'status'}
            className={`flex items-center gap-3 rounded-2xl border p-3.5 ${
              feedback.type === 'success'
                ? 'border-ok/25 bg-ok-bg text-ok'
                : feedback.type === 'warn'
                  ? 'border-warn/25 bg-warn-bg text-warn'
                  : 'border-crit/25 bg-crit-bg text-crit'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle size={18} className="shrink-0" />
            ) : feedback.type === 'warn' ? (
              <Info size={18} className="shrink-0" />
            ) : (
              <XCircle size={18} className="shrink-0" />
            )}
            <p className="flex-1 text-sm font-medium">{feedback.msg}</p>
            <button onClick={() => setFeedback(null)} className="min-h-11 min-w-24 px-2 text-xs font-medium">
              ปิด
            </button>
          </div>
        )}

        {loadError && (
          <div role="alert" className="rounded-2xl border border-crit/25 bg-crit-bg p-3.5 text-sm font-medium text-crit">
            {loadError}
          </div>
        )}

        <div className="space-y-3 rounded-[18px] border border-line bg-white p-3.5">
          <button
            onClick={() => {
              if (isReceive) {
                setLastAdded(null);
                setScanMode(true);
                return;
              }
              void openDispenseScanner();
            }}
            className="flex h-14 w-full items-center justify-center gap-3 rounded-2xl bg-ink text-base font-medium text-white active:scale-[0.99]"
          >
            <Camera size={22} />
            สแกนบาร์โค้ด
          </button>

          <form onSubmit={handleManualAdd} className="space-y-2.5">
            <div className="relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#8a8d91]" size={18} />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setShowResults(true);
                }}
                onFocus={() => setShowResults(true)}
                placeholder="พิมพ์รหัส ชื่อน้ำยา หรือบาร์โค้ด..."
                className={`${fieldClass} pl-10`}
              />
              {showResults && filteredResults.length > 0 && (
                <div className="absolute z-10 mt-2 w-full overflow-hidden rounded-2xl border border-line bg-white shadow-[0_12px_32px_rgba(29,31,32,0.16)]">
                  {filteredResults.map((item) => (
                    <button
                      key={item.itemId}
                      type="button"
                      onClick={() => addToCart(item)}
                      className="min-h-12 w-full border-b border-[#ececee] px-4 py-2.5 text-left last:border-none"
                    >
                      <p className="text-sm font-medium">{item.name}</p>
                      <p className="text-xs text-ink-muted">รหัส: {item.itemId}</p>
                    </button>
                  ))}
                </div>
              )}
              {showResults && <div className="fixed inset-0 z-0" onClick={() => setShowResults(false)} />}
            </div>
            <button type="submit" className="h-12 w-full rounded-xl border border-line bg-white text-sm font-medium">
              เพิ่มด้วยตนเอง
            </button>
          </form>
        </div>

        <div className="space-y-3">
          <div className="flex items-end justify-between px-1">
            <div>
              <p className="text-xs tracking-[0.1em] text-ink-muted">คิวรายการ</p>
              <h2 className="text-xl font-semibold">{cart.length} รายการ</h2>
            </div>
            {cart.length > 0 && (
              <button
                onClick={() => {
                  commitCart([]);
                  setLastAdded(null);
                }}
                className="min-h-11 min-w-24 rounded-full px-3 text-[13px] font-medium text-crit"
              >
                ล้างทั้งหมด
              </button>
            )}
          </div>

          {cart.length === 0 ? (
            <div className="rounded-[18px] border-2 border-dashed border-line bg-white/60 p-8 text-center">
              {isReceive ? <PackagePlus className="mx-auto mb-3 text-[#b8bbbf]" size={40} strokeWidth={1.5} /> : <HandHelping className="mx-auto mb-3 text-[#b8bbbf]" size={40} strokeWidth={1.5} />}
              <p className="text-sm text-ink-muted">เริ่มต้นด้วยการสแกนหรือค้นหา</p>
            </div>
          ) : (
            cart.map((item) => {
              const isFefoPick = !isReceive && item.availableLots?.[0]?.inventoryId === item.inventoryId;
              const canChangeLot = !isReceive && (item.availableLots?.length ?? 0) > 1;

              return (
                <div key={item.cartId} className="space-y-3 rounded-[18px] border border-line bg-white p-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="truncate font-semibold">{item.name}</h3>
                      <p className="text-xs text-ink-muted">{item.itemId}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {isFefoPick && <span className="rounded-full bg-ok-bg px-2.5 py-1 text-[11px] font-medium text-ok">FEFO แนะนำ</span>}
                      <button
                        onClick={() => removeFromCart(item.cartId)}
                        aria-label={`เอา ${item.name} ออกจากคิว`}
                        className="flex size-11 items-center justify-center rounded-xl text-ink-muted"
                      >
                        <Trash2 size={17} />
                      </button>
                    </div>
                  </div>

                  {isReceive ? (
                    <div className="grid grid-cols-1 gap-2.5">
                      <input
                        type="text"
                        value={item.lotNo}
                        onChange={(e) => updateReceiveField(item.cartId, 'lotNo', e.target.value)}
                        placeholder="เลขล็อต"
                        aria-label="เลขล็อต"
                        className={fieldClass}
                      />
                      <input
                        type="date"
                        value={item.expDate}
                        onChange={(e) => updateReceiveField(item.cartId, 'expDate', e.target.value)}
                        aria-label="วันหมดอายุ"
                        className={fieldClass}
                      />
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="rounded-[10px] bg-[#f6f6f7] px-3 py-2">
                          <p className="text-[11px] text-ink-muted">ล็อต · หมดอายุ</p>
                          <p className="text-sm font-medium">{item.lotNo} · {formatThaiDate(item.expDate)}</p>
                        </div>
                        <div className="rounded-[10px] bg-[#f6f6f7] px-3 py-2">
                          <p className="text-[11px] text-ink-muted">คงเหลือในล็อต</p>
                          <p className="text-sm font-medium">{item.maxQty} {item.unit}</p>
                        </div>
                      </div>
                      {canChangeLot && (
                        <select
                          aria-label="เปลี่ยนล็อต"
                          value={String(item.inventoryId)}
                          onChange={(e) => updateDispenseLot(item.cartId, e.target.value)}
                          className={fieldClass}
                        >
                          {item.availableLots?.map((lot) => (
                            <option key={lot.inventoryId} value={String(lot.inventoryId)}>
                              {`${lot.lotNo} | EXP ${formatThaiDate(lot.expDate)} | รับเข้า ${formatThaiDate(lot.receivedOn)}`}
                            </option>
                          ))}
                        </select>
                      )}
                    </>
                  )}

                  <div className="flex items-center justify-between gap-3">
                    <p className="text-xs text-ink-muted">
                      {isReceive ? 'จำนวนที่รับเข้า' : 'จำนวนที่เบิก'} ({item.unit})
                    </p>
                    <QtyStepper
                      value={item.qty}
                      onChange={(value) => updateQty(item.cartId, String(value))}
                      max={isReceive ? undefined : item.maxQty}
                      label={`จำนวน ${item.name}`}
                    />
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {lastAdded && sheetQty !== undefined && !confirmOpen && !scanMode && (
        <ScanResultSheet
          item={lastAdded}
          qty={sheetQty}
          onUndo={undoLastAdded}
          onDismiss={() => setLastAdded(null)}
          onScanNext={scanNext}
        />
      )}

      {cart.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-white px-[18px] pb-7 pt-3">
          <div className="mx-auto flex max-w-md items-center gap-4">
            <div>
              <p className="text-xs text-ink-muted">รวม</p>
              <p className="text-xl font-semibold">{totalUnits} หน่วย</p>
            </div>
            <button
              onClick={openConfirm}
              disabled={submitting}
              className="flex min-h-[54px] flex-1 items-center justify-center gap-2 rounded-[14px] bg-ink font-medium text-white active:scale-[0.99] disabled:opacity-50"
            >
              {submitting ? <Loader2 size={20} className="animate-spin" /> : <CheckCircle size={20} />}
              {isReceive ? `ยืนยันรับเข้า ${cart.length} รายการ` : `ยืนยันเบิกจ่าย ${cart.length} รายการ`}
            </button>
          </div>
        </div>
      )}

      <Modal
        isOpen={confirmOpen}
        onClose={() => {
          if (!submitting) {
            setConfirmOpen(false);
            setConfirmError('');
            setApproverPin('');
          }
        }}
        title={isReceive ? 'อนุมัติรายการรับเข้า' : 'อนุมัติรายการเบิกจ่าย'}
        maxWidth="max-w-md"
      >
        <div className="space-y-5">
          <div className="rounded-2xl border border-line bg-[#f6f6f7] p-4">
            <p className="text-xs text-ink-muted">ต้องมีการอนุมัติ</p>
            <p className="mt-1.5 text-sm">
              {lineApprover ? `ยืนยันผ่าน LINE ในชื่อ ${lineApprover.name}` : `กรอกชื่อผู้ใช้และ PIN เพื่ออนุมัติรายการ${isReceive ? 'รับเข้า' : 'เบิกจ่าย'}นี้`}
            </p>
          </div>

          {!lineApprover && <><div className="space-y-1.5">
            <label htmlFor="mobile-approver-username" className="ml-1 text-xs text-ink-muted">ชื่อผู้ใช้</label>
            <input
              id="mobile-approver-username"
              type="text"
              value={approverUsername}
              onChange={(e) => setApproverUsername(e.target.value)}
              placeholder="ตัวอย่าง staff01"
              autoComplete="username"
              className={fieldClass}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="mobile-approver-pin" className="ml-1 text-xs text-ink-muted">PIN</label>
            <input
              id="mobile-approver-pin"
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              value={approverPin}
              onChange={(e) => setApproverPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="4-6 หลัก"
              className={fieldClass}
            />
          </div>
          </>}

          {confirmError && (
            <div role="alert" className="rounded-2xl border border-crit/25 bg-crit-bg p-3.5 text-sm font-medium text-crit">
              {confirmError}
            </div>
          )}

          <button
            type="button"
            onClick={handleSubmit}
            disabled={submitting}
            className="flex min-h-[54px] w-full items-center justify-center gap-2 rounded-[14px] bg-ink font-medium text-white disabled:opacity-50"
          >
            {submitting ? <Loader2 className="animate-spin" size={20} /> : <CheckCircle size={20} />}
            {lineApprover ? "ยืนยันด้วย LINE" : "ยืนยันด้วย PIN"}
          </button>
        </div>
      </Modal>

      {scanMode && (
        isReceive ? (
          <QRScanner
            variant="mobile"
            title="รับเข้าคลังหลัก"
            onScan={handleScan}
            onClose={() => setScanMode(false)}
          />
        ) : (
          <QRScanner
            variant="mobile"
            title="เบิกจ่ายหน้างาน"
            continuous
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
            onScan={handleContinuousScan}
            onClose={finishScanning}
          />
        )
      )}
    </div>
  );
}
