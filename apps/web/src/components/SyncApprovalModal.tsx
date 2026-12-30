import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  ListChecks,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import {
  formatINR,
  type BillBreakdown,
  type ProviderCartGroup,
  type SyncJob,
  type SyncStepEvent,
  type ZeptoOrderResult,
  type ZeptoPaymentMethodId,
  type ZeptoPaymentMethodsResponse,
  type ZeptoPaymentStatusResult,
} from '@quicksync/shared';
import { api, streamSyncJob } from '../api';
import { useDialogFocusTrap } from '../lib/focusTrap';
import { formatClockTime, getStoreTheme } from '../lib/theme';
import { SourceBadge } from './SourceBadge';
import { useToast } from './Toast';

interface SyncApprovalModalProps {
  group: ProviderCartGroup | null;
  onClose: () => void;
  onSyncFinished: () => void;
}

type ModalStage =
  | 'confirm'
  | 'syncing'
  | 'verified'
  | 'checkout_method'
  | 'checkout_result'
  | 'error';

const DEFAULT_STEPS: SyncStepEvent[] = [
  { step: 1, totalSteps: 5, label: 'Checking your store cart', status: 'running', timestamp: '' },
  { step: 2, totalSteps: 5, label: 'Checking latest prices & stock', status: 'running', timestamp: '' },
  { step: 3, totalSteps: 5, label: 'Updating your items', status: 'running', timestamp: '' },
  { step: 4, totalSteps: 5, label: 'Confirming final bill & fees', status: 'running', timestamp: '' },
  { step: 5, totalSteps: 5, label: 'Ready for checkout', status: 'running', timestamp: '' },
];

export function SyncApprovalModal({
  group,
  onClose,
  onSyncFinished,
}: SyncApprovalModalProps) {
  const [stage, setStage] = useState<ModalStage>('confirm');
  const [isStarting, setIsStarting] = useState(false);
  const [job, setJob] = useState<SyncJob | null>(null);
  const [steps, setSteps] = useState<SyncStepEvent[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [checkedItems, setCheckedItems] = useState<Record<string, boolean>>({});
  const [paymentMethods, setPaymentMethods] = useState<ZeptoPaymentMethodsResponse | null>(null);
  const [selectedMethod, setSelectedMethod] = useState<ZeptoPaymentMethodId>('PAYMENT_LINK');
  const [orderResult, setOrderResult] = useState<ZeptoOrderResult | null>(null);
  const [paymentStatus, setPaymentStatus] = useState<ZeptoPaymentStatusResult | null>(null);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const streamCleanupRef = useRef<(() => void) | null>(null);
  const { showToast } = useToast();

  // Prevent accidentally closing mid-write sync or order call via ESC
  const containerRef = useDialogFocusTrap(
    Boolean(group),
    onClose,
    stage !== 'syncing' && !checkoutBusy,
  );

  // Reset state whenever a new store group opens
  useEffect(() => {
    streamCleanupRef.current?.();
    streamCleanupRef.current = null;
    if (group) {
      setStage('confirm');
      setIsStarting(false);
      setJob(null);
      setSteps([]);
      setErrorMessage(null);
      setCheckedItems({});
      setPaymentMethods(null);
      setSelectedMethod('PAYMENT_LINK');
      setOrderResult(null);
      setPaymentStatus(null);
      setCheckoutBusy(false);
      setCheckoutError(null);
    }
  }, [group?.provider, Boolean(group)]);

  // Cleanup EventSource on unmount
  useEffect(() => {
    return () => {
      streamCleanupRef.current?.();
      streamCleanupRef.current = null;
    };
  }, []);

  if (!group) return null;

  const theme = getStoreTheme(group.provider);
  const isDeepLinkStore = !group.meta.supportsLiveMcpCartSync;
  const sourceType = group.items[0]?.sourceType ?? 'live_mcp';
  const totalUnits = group.items.reduce((s, item) => s + item.qty, 0);

  const upsertStep = (incoming: SyncStepEvent) => {
    setSteps((prev) => {
      const idx = prev.findIndex((s) => s.step === incoming.step);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = incoming;
        return next;
      }
      return [...prev, incoming].sort((a, b) => a.step - b.step);
    });
  };

  const openZeptoPaymentOptions = async () => {
    setCheckoutError(null);
    setCheckoutBusy(true);
    setStage('checkout_method');
    try {
      const res = await api.getZeptoPaymentMethods();
      setPaymentMethods(res);
      const firstAvail = res.methods.find((m) => m.available);
      if (firstAvail) setSelectedMethod(firstAvail.id);
    } catch (err) {
      setCheckoutError(
        err instanceof Error ? err.message : 'Unable to fetch payment methods.',
      );
    } finally {
      setCheckoutBusy(false);
    }
  };

  const finishSyncSuccess = (finishedJob: SyncJob) => {
    onSyncFinished();
    const canJumpToPayment =
      group.provider === 'zepto' &&
      finishedJob.remoteCart?.sourceType === 'live_mcp' &&
      finishedJob.remoteCart.items.length > 0;

    if (canJumpToPayment) {
      void openZeptoPaymentOptions();
      return;
    }

    setStage('verified');
    showToast(
      finishedJob.remoteCart?.warnings?.length
        ? `${theme.label} synced with warnings — review carefully`
        : `${theme.label} cart verified & ready for checkout`,
      finishedJob.remoteCart?.warnings?.length ? 'warning' : 'success',
    );
  };

  const handleApproveAndSync = async () => {
    if (isStarting) return;
    setIsStarting(true);
    setErrorMessage(null);
    setSteps([]);

    try {
      const createdJob = await api.startCartSync(group.provider, {
        userApproved: true,
        approvalTimestamp: new Date().toISOString(),
        note: isDeepLinkStore
          ? 'User initiated pre-checkout checklist snapshot'
          : 'User initiated cart sync',
      });

      setJob(createdJob);
      if (Array.isArray(createdJob.steps) && createdJob.steps.length > 0) {
        setSteps(createdJob.steps);
      }

      // If server returned already-finished job immediately
      if (
        createdJob.status === 'verified' ||
        createdJob.status === 'conflict'
      ) {
        finishSyncSuccess(createdJob);
        return;
      }

      if (createdJob.status === 'failed') {
        setStage('error');
        setErrorMessage(createdJob.errorMessage ?? 'Sync failed on server.');
        return;
      }

      setStage('syncing');

      streamCleanupRef.current?.();
      streamCleanupRef.current = streamSyncJob(createdJob.id, {
        onStep: (step) => {
          upsertStep(step);
        },
        onJob: (updatedJob) => {
          setJob(updatedJob);
          if (Array.isArray(updatedJob.steps) && updatedJob.steps.length > 0) {
            setSteps(updatedJob.steps);
          }
        },
        onComplete: (finalJob) => {
          setJob(finalJob);
          if (Array.isArray(finalJob.steps) && finalJob.steps.length > 0) {
            setSteps(finalJob.steps);
          }
          if (finalJob.status === 'failed') {
            setStage('error');
            setErrorMessage(finalJob.errorMessage ?? 'Cart sync failed.');
            showToast(`${theme.label} sync failed`, 'error');
          } else {
            finishSyncSuccess(finalJob);
          }
        },
        onError: (msg) => {
          setStage('error');
          setErrorMessage(msg);
          showToast(msg, 'error');
        },
      });
    } catch (err) {
      setStage('error');
      setErrorMessage(err instanceof Error ? err.message : 'Unable to start sync job');
      showToast('Sync blocked or failed', 'error');
    } finally {
      setIsStarting(false);
    }
  };

  const remoteSnapshot = job?.remoteCart ?? null;
  const displayBill: BillBreakdown = remoteSnapshot?.bill ?? group.bill;
  const snapshotMatchesDraft =
    Boolean(group.remoteCartSnapshot) &&
    group.remoteCartSnapshot!.items.length === group.items.length &&
    group.remoteCartSnapshot!.items.every((ri) =>
      group.items.some((di) => di.externalSkuId === ri.externalSkuId && di.qty === ri.qty),
    );
  const authoritativeTotal =
    paymentMethods?.orderTotal ??
    remoteSnapshot?.bill.grandTotal ??
    (snapshotMatchesDraft ? group.remoteCartSnapshot!.bill.grandTotal : null);
  const checkoutTotal = authoritativeTotal ?? displayBill.grandTotal;
  const isLiveZeptoCart =
    group.provider === 'zepto' && remoteSnapshot?.sourceType === 'live_mcp';

  const handleOpenZeptoCheckout = openZeptoPaymentOptions;

  const handlePlaceZeptoOrder = async () => {
    if (!paymentMethods || checkoutBusy) return;
    const confirmedTotal = paymentMethods.orderTotal ?? displayBill.grandTotal;
    setCheckoutError(null);
    setCheckoutBusy(true);
    try {
      const result = await api.confirmZeptoOrder({
        paymentMethod: selectedMethod,
        userApproved: true,
        confirmedTotal,
        approvalTimestamp: new Date().toISOString(),
      });
      setOrderResult(result);
      if (result.cartReset) {
        // Reset payment options/selection immediately after successful COD order
        setPaymentMethods(null);
        setSelectedMethod('PAYMENT_LINK');
        setJob(null);
        setSteps([]);
        setCheckedItems({});
      }
      setStage('checkout_result');
      onSyncFinished();
      showToast(
        result.ok
          ? result.paymentMethod === 'PAYMENT_LINK'
            ? 'Payment link ready!'
            : 'Order placed! Cart and payment details reset.'
          : 'Order confirmation returned an error',
        result.ok ? 'success' : 'error',
      );
    } catch (err) {
      setCheckoutError(
        err instanceof Error ? err.message : 'Failed to place order.',
      );
      showToast('Failed to place order', 'error');
    } finally {
      setCheckoutBusy(false);
    }
  };

  const handleCheckPaymentStatus = async () => {
    if (!orderResult?.orderId || checkoutBusy) return;
    setCheckoutBusy(true);
    setCheckoutError(null);
    try {
      const status = await api.checkZeptoPaymentStatus(orderResult.orderId);
      setPaymentStatus(status);
      if (status.paid || status.cartReset) {
        // Reset cart & payment state once online payment succeeds
        setPaymentMethods(null);
        setSelectedMethod('PAYMENT_LINK');
        setJob(null);
        setSteps([]);
        setCheckedItems({});
        onSyncFinished();
        showToast('Payment successful! Cart and payment details reset.', 'success');
      } else {
        showToast(`Payment status: ${status.status}`, 'info');
      }
    } catch (err) {
      setCheckoutError(
        err instanceof Error ? err.message : 'Could not check payment status.',
      );
    } finally {
      setCheckoutBusy(false);
    }
  };

  const progressSteps = steps.length > 0 ? steps : DEFAULT_STEPS;
  const totalExpectedSteps = Math.max(
    5,
    ...progressSteps.map((s) => s.totalSteps || 5),
  );
  const completedCount = progressSteps.filter(
    (s) => s.status === 'done' || s.status === 'warning',
  ).length;
  const progressPct =
    stage === 'verified'
      ? 100
      : Math.max(10, Math.round((completedCount / totalExpectedSteps) * 100));

  return (
    <div
      className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={() => {
        if (stage !== 'syncing') onClose();
      }}
    >
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="sync-modal-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="animate-sheet-up flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-[20px] bg-white shadow-2xl sm:rounded-[20px]"
      >
        {/* Top Accent Header */}
        <div
          style={{
            backgroundColor: theme.headerBg,
            color: theme.headerText,
          }}
          className="flex items-center justify-between gap-3 px-4 py-3.5"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4.5 w-4.5 shrink-0" aria-hidden="true" />
              <h2 id="sync-modal-title" className="font-display truncate text-[16px] font-extrabold">
                {stage === 'confirm' && `Review & Sync · ${theme.label}`}
                {stage === 'syncing' && `Syncing to ${theme.label}…`}
                {stage === 'verified' && `Verified Snapshot · ${theme.label}`}
                {stage === 'checkout_method' && `Checkout · ${theme.label}`}
                {stage === 'checkout_result' &&
                  (orderResult?.ok ? `Order Update · ${theme.label}` : `Order Issue · ${theme.label}`)}
                {stage === 'error' && `Sync Blocked · ${theme.label}`}
              </h2>
            </div>
            <p
              style={{ color: theme.headerSubText }}
              className="mt-0.5 text-xs font-medium"
            >
              {stage === 'confirm' && 'Review items & totals before continuing to checkout.'}
              {stage === 'syncing' && 'Updating your cart with the latest prices and stock'}
              {stage === 'verified' &&
                'Your cart is updated with the latest prices from the store'}
              {stage === 'checkout_method' &&
                'Choose payment method & place real Zepto order'}
              {stage === 'checkout_result' &&
                'Live response from Zepto order endpoint'}
              {stage === 'error' && 'Your local draft cart is untouched'}
            </p>
          </div>
          {stage !== 'syncing' && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close approval modal"
              style={{ backgroundColor: theme.headerChipBg, color: theme.headerText }}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition hover:brightness-95"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        {/* Scrollable Body */}
        <div className="overflow-y-auto px-4 py-4">
          {/* STAGE 1: CONFIRM */}
          {stage === 'confirm' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EBEBEB] bg-[#F8FAFC] px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <SourceBadge sourceType={sourceType} />
                  <span className="text-xs font-semibold text-[#4B5563]">
                    {totalUnits} {totalUnits === 1 ? 'unit' : 'units'} · {group.items.length}{' '}
                    {group.items.length === 1 ? 'item' : 'items'}
                  </span>
                </div>
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#181818]">
                  <Clock className="h-3.5 w-3.5 text-[#5A626D]" aria-hidden="true" />
                  ~{group.meta.baseEtaMinutes} min ETA
                </span>
              </div>

              {isDeepLinkStore && (
                <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                  <ListChecks className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                  <p className="leading-relaxed">
                    <strong>Shopping Checklist:</strong> Open each item below directly inside
                    Blinkit to finish checkout.
                  </p>
                </div>
              )}

              {/* Exact item list */}
              <div className="rounded-xl border border-[#EBEBEB] bg-white">
                <div className="border-b border-[#F1F3F5] px-3 py-2 text-[11px] font-extrabold uppercase tracking-wider text-[#5A626D]">
                  Items to {isDeepLinkStore ? 'Verify' : 'Sync'}
                </div>
                <ul className="divide-y divide-[#F1F3F5]">
                  {group.items.map((item) => (
                    <li
                      key={`${item.provider}:${item.externalSkuId}`}
                      className="flex items-center justify-between gap-3 px-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-bold text-[#181818]">{item.name}</p>
                        <p className="text-[11px] text-[#5A626D]">
                          {item.packSize} · {formatINR(item.snapshotPrice)} × {item.qty}
                          {item.maxPurchasableQty !== null && (
                            <span className="ml-1.5 text-amber-800">
                              (Max {item.maxPurchasableQty})
                            </span>
                          )}
                        </p>
                      </div>
                      <span className="tabular-nums text-[13px] font-extrabold text-[#181818]">
                        {formatINR(item.snapshotPrice * item.qty)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Bill Summary — always aligned with the store's authoritative total */}
              <div className="rounded-xl border border-[#EBEBEB] bg-[#F8FAFC] p-3 text-xs">
                <div className="space-y-1.5 text-[#4B5563]">
                  <div className="flex justify-between">
                    <span>Item total</span>
                    <span className="tabular-nums font-semibold text-[#181818]">
                      {formatINR(group.bill.itemTotal)}
                    </span>
                  </div>
                  {authoritativeTotal !== null ? (
                    <div className="flex justify-between">
                      <span>Delivery, handling &amp; taxes</span>
                      <span className="tabular-nums font-semibold text-[#181818]">
                        {formatINR(Math.max(0, authoritativeTotal - group.bill.itemTotal))}
                      </span>
                    </div>
                  ) : (
                    <div className="flex justify-between">
                      <span>Delivery, handling &amp; taxes</span>
                      <span className="font-medium text-[#5A626D]">
                        Confirmed at checkout
                      </span>
                    </div>
                  )}
                </div>
                <div className="mt-2.5 flex items-center justify-between border-t border-[#E2E8F0] pt-2.5 text-sm font-extrabold text-[#181818]">
                  <span>{authoritativeTotal !== null ? 'Total To Pay' : 'Items Subtotal'}</span>
                  <span className="tabular-nums font-display text-base">
                    {formatINR(authoritativeTotal ?? group.bill.itemTotal)}
                  </span>
                </div>
              </div>

              {/* Direct sync summary (no extra checkbox friction) */}
              <div className="rounded-xl border border-emerald-200 bg-[#F7FFF9] p-3 text-xs leading-relaxed text-emerald-950">
                Click below to{' '}
                <strong>
                  {isDeepLinkStore
                    ? `verify & generate your ${theme.label} checklist`
                    : `sync these items to ${theme.label}`}
                </strong>
                . Payment never runs automatically.
              </div>
            </div>
          )}

          {/* STAGE 2: LIVE SSE PROGRESS */}
          {stage === 'syncing' && (
            <div className="space-y-4 py-1">
              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs font-bold text-[#4B5563]">
                  <span>Live verification progress</span>
                  <span className="tabular-nums">{progressPct}%</span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#ECEFF2]">
                  <div
                    style={{
                      width: `${progressPct}%`,
                      backgroundColor: theme.ctaBg,
                    }}
                    className="h-full rounded-full transition-all duration-300"
                  />
                </div>
              </div>

              <ol className="space-y-2.5" aria-live="polite">
                {progressSteps.map((s) => {
                  const isDone = s.status === 'done';
                  const isWarn = s.status === 'warning';
                  const isErr = s.status === 'error';
                  const isRunning = s.status === 'running';

                  return (
                    <li
                      key={`${s.step}-${s.label}`}
                      className={`flex items-start gap-3 rounded-xl border p-3 ${
                        isDone
                          ? 'border-emerald-200 bg-emerald-50/70'
                          : isWarn
                            ? 'border-amber-200 bg-amber-50'
                            : isErr
                              ? 'border-rose-200 bg-rose-50'
                              : 'border-[#EBEBEB] bg-[#F8FAFC]'
                      }`}
                    >
                      <span className="mt-0.5 shrink-0">
                        {isDone && <CheckCircle2 className="h-5 w-5 text-emerald-600" aria-hidden="true" />}
                        {isWarn && <AlertTriangle className="h-5 w-5 text-amber-600" aria-hidden="true" />}
                        {isErr && <XCircle className="h-5 w-5 text-rose-600" aria-hidden="true" />}
                        {isRunning && (
                          <Loader2
                            className="h-5 w-5 animate-spin text-[#4B5563]"
                            aria-hidden="true"
                          />
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] font-bold text-[#181818]">
                            {s.label}
                          </span>
                          {s.timestamp && (
                            <span className="tabular-nums text-[10.5px] font-medium text-[#66707D]">
                              {formatClockTime(s.timestamp)}
                            </span>
                          )}
                        </div>
                        {s.detail && (
                          <p className="mt-0.5 text-xs text-[#4B5563]">{s.detail}</p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>
          )}

          {/* STAGE 3: VERIFIED PRE-CHECKOUT SNAPSHOT */}
          {stage === 'verified' && remoteSnapshot && (
            <div className="space-y-3.5">
              <div className="flex items-start justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                <div className="flex items-start gap-2.5">
                  <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" aria-hidden="true" />
                  <div>
                    <p className="font-display text-sm font-extrabold text-emerald-950">
                      {isDeepLinkStore
                        ? 'Checklist Verified & Ready'
                        : 'Pre-Checkout Cart Verified'}
                    </p>
                    <p className="mt-0.5 text-xs text-emerald-900/80">
                      ETA ~{remoteSnapshot.etaMinutes} mins · Verified{' '}
                      {formatClockTime(remoteSnapshot.verifiedAt)}
                    </p>
                  </div>
                </div>
                <SourceBadge sourceType={remoteSnapshot.sourceType} compact />
              </div>

              {/* Warnings banner (stock caps / price drift) */}
              {remoteSnapshot.warnings.length > 0 && (
                <div
                  role="alert"
                  className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950"
                >
                  <div className="flex items-center gap-1.5 font-extrabold">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                    Changes detected during verification
                  </div>
                  <ul className="mt-1.5 list-disc space-y-1 pl-5">
                    {remoteSnapshot.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Authoritative remote items / interactive checklist for Blinkit */}
              <div className="rounded-xl border border-[#EBEBEB] bg-white">
                <div className="flex items-center justify-between border-b border-[#F1F3F5] px-3 py-2">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#5A626D]">
                    {isDeepLinkStore ? 'Interactive Handoff Checklist' : 'Authoritative Cart Items'}
                  </span>
                  <span className="text-[11px] font-semibold text-[#5A626D]">
                    {remoteSnapshot.items.length} items
                  </span>
                </div>
                <ul className="divide-y divide-[#F1F3F5]">
                  {remoteSnapshot.items.map((line) => {
                    const isChecked = Boolean(checkedItems[line.externalSkuId]);
                    return (
                      <li
                        key={line.externalSkuId}
                        className="flex items-start justify-between gap-2.5 px-3 py-2.5"
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          {isDeepLinkStore && (
                            <button
                              type="button"
                              onClick={() =>
                                setCheckedItems((prev) => ({
                                  ...prev,
                                  [line.externalSkuId]: !prev[line.externalSkuId],
                                }))
                              }
                              aria-label={`Mark ${line.name} ${isChecked ? 'incomplete' : 'added in Blinkit'}`}
                              className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border transition ${
                                isChecked
                                  ? 'border-[#0C831F] bg-[#0C831F] text-white'
                                  : 'border-[#CBD2D9] bg-white text-transparent'
                              }`}
                            >
                              <Check className="h-4 w-4 stroke-[3]" aria-hidden="true" />
                            </button>
                          )}
                          <div className="min-w-0 flex-1">
                            <p
                              className={`text-[13px] font-bold leading-snug ${
                                isChecked ? 'text-[#767E8A] line-through' : 'text-[#181818]'
                              }`}
                            >
                              {line.name}
                            </p>
                            <p className="mt-0.5 text-[11px] text-[#5A626D]">
                              {line.packSize} · Qty{' '}
                              <strong className="text-[#181818]">{line.qty}</strong>
                              {line.cappedByStock && (
                                <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                                  Capped (req {line.requestedQty})
                                </span>
                              )}
                            </p>
                            {line.note && (
                              <p className="mt-0.5 text-[11px] font-medium text-amber-800">
                                {line.note}
                              </p>
                            )}
                            {isDeepLinkStore && (
                              <a
                                href={line.deepLinkUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="mt-1 inline-flex items-center gap-1 text-[11px] font-bold text-[#0A6E1A] underline underline-offset-2"
                              >
                                Open item
                                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                              </a>
                            )}
                          </div>
                        </div>
                        <span className="tabular-nums shrink-0 text-[13px] font-extrabold text-[#181818]">
                          {formatINR(line.lineTotal)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>

              {/* Verified Bill Details */}
              <div className="rounded-xl border border-[#EBEBEB] bg-[#F8FAFC] p-3 text-xs">
                <div className="space-y-1.5 text-[#4B5563]">
                  <div className="flex justify-between">
                    <span>Verified item total</span>
                    <span className="tabular-nums font-semibold text-[#181818]">
                      {formatINR(displayBill.itemTotal)}
                    </span>
                  </div>
                  {displayBill.itemSavings > 0 && (
                    <div className="flex justify-between font-bold text-emerald-700">
                      <span>MRP savings</span>
                      <span className="tabular-nums">−{formatINR(displayBill.itemSavings)}</span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span>Delivery fee</span>
                    <span className="tabular-nums font-semibold text-[#181818]">
                      {displayBill.deliveryFee === 0 ? 'FREE' : formatINR(displayBill.deliveryFee)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Handling fee</span>
                    <span className="tabular-nums font-semibold text-[#181818]">
                      {formatINR(displayBill.handlingFee)}
                    </span>
                  </div>
                  {displayBill.smallCartFee > 0 && (
                    <div className="flex justify-between">
                      <span>Small cart fee</span>
                      <span className="tabular-nums font-semibold text-[#181818]">
                        {formatINR(displayBill.smallCartFee)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span>GST estimate</span>
                    <span className="tabular-nums font-semibold text-[#181818]">
                      {formatINR(displayBill.gstEstimate)}
                    </span>
                  </div>
                </div>
                <div className="mt-2.5 flex items-center justify-between border-t border-[#E2E8F0] pt-2.5 text-sm font-extrabold text-[#181818]">
                  <span>Verified To Pay</span>
                  <span className="tabular-nums font-display text-base">
                    {formatINR(displayBill.grandTotal)}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* STAGE 4: ZEPTO PAYMENT METHOD SELECTION */}
          {stage === 'checkout_method' && (
            <div className="space-y-4">
              {checkoutBusy && !paymentMethods && (
                <div className="flex flex-col items-center gap-2 py-8 text-xs font-semibold text-[#5A626D]">
                  <Loader2 className="h-6 w-6 animate-spin text-[#F9105E]" aria-hidden="true" />
                  Loading live payment methods from Zepto…
                </div>
              )}

              {checkoutError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
                >
                  {checkoutError}
                </div>
              )}

              {paymentMethods && (
                <>
                  <div className="rounded-xl border border-[#EBEBEB] bg-[#F8FAFC] px-3.5 py-3 text-xs">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-[11px] font-bold uppercase tracking-wider text-[#5A626D]">
                          Total To Pay ({theme.shortLabel})
                        </p>
                        <p className="text-xs text-[#5A626D]">
                          {paymentMethods.totalItems ?? remoteSnapshot?.items.length ?? 0} item(s) in live cart
                        </p>
                      </div>
                      <span className="font-display tabular-nums text-xl font-extrabold text-[#181818]">
                        {formatINR(checkoutTotal)}
                      </span>
                    </div>
                    <div className="mt-2.5 space-y-1 border-t border-[#E2E8F0] pt-2 text-[#4B5563]">
                      <div className="flex justify-between">
                        <span>Item total</span>
                        <span className="tabular-nums font-semibold text-[#181818]">
                          {formatINR(displayBill.itemTotal)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>Delivery, handling &amp; taxes</span>
                        <span className="tabular-nums font-semibold text-[#181818]">
                          {formatINR(Math.max(0, checkoutTotal - displayBill.itemTotal))}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#5A626D]">
                      Choose Payment Method
                    </p>
                    {paymentMethods.methods.map((method) => {
                      const selected = selectedMethod === method.id;
                      return (
                        <button
                          key={method.id}
                          type="button"
                          onClick={() => setSelectedMethod(method.id)}
                          className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition ${
                            selected
                              ? 'border-[#F9105E] bg-[#FFF1F5]'
                              : 'border-[#E2E8F0] bg-white hover:bg-[#F8FAFC]'
                          }`}
                        >
                          <CreditCard
                            className={`mt-0.5 h-5 w-5 shrink-0 ${
                              selected ? 'text-[#F9105E]' : 'text-[#5A626D]'
                            }`}
                            aria-hidden="true"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="text-[13px] font-extrabold text-[#181818]">
                              {method.label}
                            </p>
                            <p className="mt-0.5 text-xs text-[#5A626D]">{method.description}</p>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {paymentMethods.unavailableNotes.length > 0 && (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                      <p className="font-bold text-slate-700">Unavailable:</p>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4">
                        {paymentMethods.unavailableNotes.map((note, idx) => (
                          <li key={idx}>{note}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-950">
                    <strong>Real order notice:</strong> Clicking <strong>Pay Now</strong>{' '}
                    submits a live order directly on Zepto using your selected payment method.
                  </p>
                </>
              )}
            </div>
          )}

          {/* STAGE 5: ZEPTO ORDER RESULT & PAYMENT LINK STATUS */}
          {stage === 'checkout_result' && orderResult && (
            <div className="space-y-3.5 py-1">
              <div
                className={`rounded-xl border p-3.5 text-xs ${
                  orderResult.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                    : 'border-rose-200 bg-rose-50 text-rose-950'
                }`}
              >
                <div className="flex items-center gap-2 font-display text-sm font-extrabold">
                  {orderResult.ok ? (
                    <CheckCircle2 className="h-5 w-5 text-emerald-600" aria-hidden="true" />
                  ) : (
                    <XCircle className="h-5 w-5 text-rose-600" aria-hidden="true" />
                  )}
                  {orderResult.ok
                    ? orderResult.paymentMethod === 'COD'
                      ? 'Cash on Delivery Order Placed'
                      : 'Online Payment Order Created'
                    : 'Could Not Place Order'}
                </div>
                <p className="mt-1.5 leading-relaxed">{orderResult.message}</p>
                {orderResult.orderId && (
                  <p className="mt-1 font-mono text-[11px]">
                    Order ID: <strong>{orderResult.orderId}</strong>
                  </p>
                )}
              </div>

              {orderResult.scopeReauthRequired && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                  <strong>Extra permission needed:</strong> Please sign in again to Zepto and
                  accept the permissions to place your order.
                </div>
              )}

              {orderResult.paymentUrl && (
                <a
                  href={orderResult.paymentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#F9105E] px-4 text-sm font-extrabold text-white shadow-sm hover:brightness-95"
                >
                  Open Secure Zepto Payment Link
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                </a>
              )}

              {paymentStatus && (
                <div
                  className={`rounded-xl border p-3 text-xs ${
                    paymentStatus.paid
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                      : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#181818]'
                  }`}
                >
                  <p className="font-extrabold">
                    Payment Status: {paymentStatus.status}
                  </p>
                  <p className="mt-0.5 opacity-90">{paymentStatus.message}</p>
                  {(paymentStatus.paid || paymentStatus.cartReset) && (
                    <p className="mt-1.5 font-bold text-emerald-800">
                      Cart and payment details have been reset.
                    </p>
                  )}
                </div>
              )}

              {orderResult.cartReset && !paymentStatus && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-bold text-emerald-900">
                  Cart and payment details have been reset.
                </div>
              )}

              {checkoutError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
                  {checkoutError}
                </div>
              )}
            </div>
          )}

          {/* ERROR STAGE */}
          {stage === 'error' && (
            <div className="space-y-3 py-2 text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-rose-50 text-rose-600">
                <XCircle className="h-8 w-8" aria-hidden="true" />
              </div>
              <h3 className="font-display text-base font-extrabold text-[#181818]">
                Could not complete sync
              </h3>
              <p className="mx-auto max-w-sm rounded-xl bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
                {errorMessage ?? 'Could not update your cart right now. Please try again.'}
              </p>
              <p className="text-xs text-[#5A626D]">
                Inspect the <strong>Log</strong> tab for details.
              </p>
            </div>
          )}
        </div>

        {/* Sticky Footer Actions */}
        <div className="border-t border-[#EBEBEB] bg-white px-4 py-3 pb-safe">
          {stage === 'confirm' && (
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[48px] flex-1 rounded-xl border border-[#D4D9DF] bg-white px-3 text-sm font-bold text-[#4B5563] hover:bg-[#F7F9FB]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleApproveAndSync()}
                disabled={isStarting}
                style={{
                  backgroundColor: theme.ctaBg,
                  color: theme.ctaText,
                }}
                className="min-h-[48px] flex-[2] inline-flex items-center justify-center gap-2 rounded-xl px-4 text-sm font-extrabold shadow-sm transition active:scale-[0.98] disabled:cursor-not-allowed"
              >
                {isStarting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Starting…
                  </>
                ) : (
                  <>
                    <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                    Proceed to Pay
                  </>
                )}
              </button>
            </div>
          )}

          {stage === 'syncing' && (
            <p className="py-1.5 text-center text-xs font-semibold text-[#5A626D]">
              Please keep this open while we check the latest prices…
            </p>
          )}

          {stage === 'verified' && remoteSnapshot && (
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[48px] flex-1 rounded-xl border border-[#D4D9DF] bg-white px-3 text-sm font-bold text-[#4B5563] hover:bg-[#F7F9FB]"
              >
                Done
              </button>
              {isLiveZeptoCart ? (
                <button
                  type="button"
                  onClick={() => void handleOpenZeptoCheckout()}
                  style={{
                    backgroundColor: theme.ctaBg,
                    color: theme.ctaText,
                  }}
                  className="min-h-[48px] flex-[2] inline-flex items-center justify-center gap-2 rounded-xl px-4 text-sm font-extrabold shadow-sm transition hover:brightness-95"
                >
                  <CreditCard className="h-4 w-4" aria-hidden="true" />
                  Proceed to Zepto Checkout
                </button>
              ) : (
                <a
                  href={remoteSnapshot.checkoutUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    backgroundColor: theme.ctaBg,
                    color: theme.ctaText,
                  }}
                  className="min-h-[48px] flex-[2] inline-flex items-center justify-center gap-2 rounded-xl px-4 text-sm font-extrabold shadow-sm transition hover:brightness-95"
                >
                  Open {theme.shortLabel} to Checkout
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                </a>
              )}
            </div>
          )}

          {stage === 'checkout_method' && (
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setStage('confirm')}
                disabled={checkoutBusy}
                className="min-h-[48px] flex-1 inline-flex items-center justify-center gap-1 rounded-xl border border-[#D4D9DF] bg-white px-3 text-sm font-bold text-[#4B5563]"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                Back
              </button>
              <button
                type="button"
                onClick={() => void handlePlaceZeptoOrder()}
                disabled={!paymentMethods || paymentMethods.methods.length === 0 || checkoutBusy}
                style={{ backgroundColor: theme.ctaBg, color: theme.ctaText }}
                className="min-h-[48px] flex-[2] inline-flex items-center justify-center gap-2 rounded-xl px-4 text-sm font-extrabold shadow-sm disabled:opacity-50"
              >
                {checkoutBusy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Placing order…
                  </>
                ) : (
                  `Pay Now · ${formatINR(checkoutTotal)}`
                )}
              </button>
            </div>
          )}

          {stage === 'checkout_result' && orderResult && (
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[48px] flex-1 rounded-xl border border-[#D4D9DF] bg-white px-3 text-sm font-bold text-[#4B5563]"
              >
                Close
              </button>
              {orderResult.orderId && orderResult.paymentMethod === 'PAYMENT_LINK' && (
                <button
                  type="button"
                  onClick={() => void handleCheckPaymentStatus()}
                  disabled={checkoutBusy}
                  className="min-h-[48px] flex-[1.6] inline-flex items-center justify-center gap-2 rounded-xl bg-[#181818] px-3 text-sm font-extrabold text-white disabled:opacity-50"
                >
                  <RefreshCw className={`h-4 w-4 ${checkoutBusy ? 'animate-spin' : ''}`} aria-hidden="true" />
                  Check Payment Status
                </button>
              )}
            </div>
          )}

          {stage === 'error' && (
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[48px] flex-1 rounded-xl border border-[#D4D9DF] bg-white px-3 text-sm font-bold text-[#4B5563]"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  setStage('confirm');
                  setErrorMessage(null);
                }}
                className="min-h-[48px] flex-[1.5] rounded-xl bg-[#181818] px-3 text-sm font-bold text-white"
              >
                Back to Review
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
