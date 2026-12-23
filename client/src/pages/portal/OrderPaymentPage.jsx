import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  KeyRound,
  QrCode,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  XCircle,
  Zap
} from 'lucide-react';
import axiosClient from '../../api/axiosClient';
import OrderIntegrityButton from '../../components/portal/OrderIntegrityButton';

const ORDER_STATUSES = {
  PENDING: 'Chờ xác nhận thanh toán',
  CONFIRMED: 'Đã xác nhận thanh toán',
  COMPLETED: 'Hoàn tất',
  CANCELLED: 'Đã hủy'
};

const STATUS_BADGE = {
  PENDING: 'bg-amber-50 text-amber-800 border-amber-200',
  CONFIRMED: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  COMPLETED: 'bg-emerald-100 text-emerald-900 border-emerald-300',
  CANCELLED: 'bg-rose-50 text-rose-800 border-rose-200'
};

const PROVIDER_LABELS = {
  sepay_sandbox: 'SePay VietQR Sandbox Gateway',
  sepay_production: 'SePay VietQR Payment Gateway',
  vietqr_dev_api: 'VietQR Official Sandbox (dev.vietqr.org)',
  local_sandbox_fallback: 'VietQR Local Sandbox (Dự phòng offline)',
  local_sandbox: 'VietQR Local Sandbox Simulator',
  vietqr_live: 'VietQR Chuyển khoản Ngân hàng'
};

/**
 * Giao diện Thanh toán riêng biệt cho từng Đơn hàng (/orders/:id/payment).
 */
export default function OrderPaymentPage() {
  const { id } = useParams();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();

  const [session, setSession] = useState(() => {
    const preloaded = location.state?.order;
    if (preloaded && String(preloaded.orderId) === String(id)) {
      const items = preloaded.items || [];
      return {
        orderId: preloaded.orderId,
        status: preloaded.status,
        paymentMethod: preloaded.paymentMethod,
        totalAmount: preloaded.totalAmount,
        note: preloaded.note || '',
        createdAt: preloaded.createdAt,
        items,
        totalQuantity: items.reduce((s, it) => s + Number(it.Quantity || 0), 0),
        vietqrUrl: preloaded.vietqrUrl,
        sandboxEnabled: preloaded.payment?.sandboxEnabled,
        payment: preloaded.payment
      };
    }
    return null;
  });

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [qrFailed, setQrFailed] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [verifyingSepay, setVerifyingSepay] = useState(false);
  const [paymentNotice, setPaymentNotice] = useState(null);
  const [lastTx, setLastTx] = useState(null);
  const [copiedField, setCopiedField] = useState('');
  const handledReturnRef = useRef('');

  const fetchPaymentSession = useCallback(
    async (signal) => {
      setLoading(true);
      setLoadError('');
      try {
        const res = await axiosClient.get(`/orders/${encodeURIComponent(id)}/vietqr`, { signal });
        if (!signal?.aborted) {
          setSession(res.data?.data || null);
          setQrFailed(false);
        }
      } catch (err) {
        if (!signal?.aborted) {
          setLoadError(
            err.response?.data?.message || 'Không thể tải thông tin thanh toán của đơn hàng này.'
          );
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [id]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchPaymentSession(controller.signal);
    return () => controller.abort();
  }, [fetchPaymentSession]);

  // Tự động đối soát Server-to-Server với SePay khi người dùng quay về từ cổng thanh toán
  useEffect(() => {
    const paymentState = searchParams.get('payment');
    if (!paymentState || !id || !/^[1-9]\d*$/.test(String(id))) {
      return undefined;
    }

    const returnKey = `${id}:${paymentState}:${searchParams.get('invoice') || ''}`;
    if (handledReturnRef.current === returnKey) {
      return undefined;
    }
    handledReturnRef.current = returnKey;
    setSearchParams({}, { replace: true });

    if (paymentState === 'cancel') {
      setPaymentNotice({
        type: 'info',
        message:
          'Bạn đã hủy phiên thanh toán trên cổng SePay. Bạn có thể bấm Mở Cổng Quét Mã VietQR SePay bên dưới để thanh toán lại.'
      });
      return undefined;
    }

    let cancelled = false;
    const verifyReturnedPayment = async () => {
      setVerifyingSepay(true);
      try {
        let verifyRes = await axiosClient.post(`/orders/${encodeURIComponent(id)}/sepay/verify`, {});
        if (!verifyRes.data?.data?.paid && paymentState === 'success') {
          await new Promise((r) => setTimeout(r, 1500));
          verifyRes = await axiosClient.post(`/orders/${encodeURIComponent(id)}/sepay/verify`, {});
        }
        if (cancelled) return;

        const result = verifyRes.data?.data;
        if (result?.order) {
          setSession((prev) => ({
            ...(prev || {}),
            ...result.order,
            totalQuantity: (result.order.items || []).reduce(
              (s, it) => s + Number(it.Quantity || 0),
              0
            )
          }));
        }
        if (result?.paid) {
          if (result.transaction) {
            setLastTx(result.transaction);
          }
          setPaymentNotice({
            type: 'success',
            message:
              'Thanh toán VietQR qua cổng SePay đã được đối soát thành công! Bản quyền số đã sẵn sàng trong Kho License.'
          });
        } else {
          setPaymentNotice({
            type: paymentState === 'error' ? 'error' : 'info',
            message:
              verifyRes.data?.message ||
              'Cổng SePay chưa ghi nhận giao dịch hoàn tất. Nếu bạn vừa chuyển khoản, hãy bấm Kiểm tra kết quả SePay sau ít giây.'
          });
        }
      } catch (err) {
        if (!cancelled) {
          setPaymentNotice({
            type: 'error',
            message:
              err.response?.data?.message ||
              'Không thể đối soát tự động với cổng SePay. Vui lòng bấm Kiểm tra kết quả SePay.'
          });
        }
      } finally {
        if (!cancelled) {
          setVerifyingSepay(false);
        }
      }
    };

    verifyReturnedPayment();
    return () => {
      cancelled = true;
    };
  }, [id, searchParams, setSearchParams]);

  const handleVerifySepayPayment = async () => {
    if (!session?.orderId || verifyingSepay) return;
    setVerifyingSepay(true);
    setPaymentNotice(null);
    try {
      const res = await axiosClient.post(`/orders/${session.orderId}/sepay/verify`, {});
      const result = res.data?.data;
      if (result?.order) {
        setSession((prev) => ({
          ...(prev || {}),
          ...result.order,
          totalQuantity: (result.order.items || []).reduce(
            (s, it) => s + Number(it.Quantity || 0),
            0
          )
        }));
      }
      if (result?.paid) {
        if (result.transaction) {
          setLastTx(result.transaction);
        }
        setPaymentNotice({
          type: 'success',
          message: res.data?.message || 'Đã xác nhận thanh toán từ cổng SePay thành công!'
        });
      } else {
        setPaymentNotice({
          type: 'info',
          message:
            res.data?.message || 'Cổng SePay chưa ghi nhận thanh toán hoàn tất cho đơn hàng này.'
        });
      }
    } catch (err) {
      setPaymentNotice({
        type: 'error',
        message: err.response?.data?.message || 'Không thể đối soát trạng thái thanh toán với SePay.'
      });
    } finally {
      setVerifyingSepay(false);
    }
  };

  const handleSimulateLocalSandbox = async () => {
    if (!session?.orderId || simulating) return;
    setSimulating(true);
    setPaymentNotice(null);
    try {
      const res = await axiosClient.post(`/orders/${session.orderId}/vietqr/simulate`, {});
      const updatedOrder = res.data?.data?.order;
      const tx = res.data?.data?.transaction;
      if (updatedOrder) {
        setSession((prev) => ({
          ...(prev || {}),
          ...updatedOrder,
          totalQuantity: (updatedOrder.items || []).reduce(
            (s, it) => s + Number(it.Quantity || 0),
            0
          )
        }));
      }
      if (tx) {
        setLastTx(tx);
      }
      setPaymentNotice({
        type: 'success',
        message:
          res.data?.message ||
          'Giả lập thanh toán VietQR Sandbox thành công! Đơn hàng đã chuyển sang Đã xác nhận.'
      });
    } catch (err) {
      setPaymentNotice({
        type: 'error',
        message: err.response?.data?.message || 'Giả lập thanh toán VietQR Sandbox thất bại.'
      });
    } finally {
      setSimulating(false);
    }
  };

  const handleCopyText = async (key, value) => {
    if (!value || !navigator?.clipboard) return;
    try {
      await navigator.clipboard.writeText(String(value));
      setCopiedField(key);
      setTimeout(() => setCopiedField(''), 2000);
    } catch {
      setCopiedField('');
    }
  };

  if (loading && !session) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-2">
        <RefreshCw className="w-6 h-6 animate-spin text-emerald-600 mx-auto" />
        <p className="text-sm font-medium text-slate-700">
          Đang khởi tạo giao diện thanh toán an toàn cho đơn hàng #{id}…
        </p>
      </div>
    );
  }

  if (loadError && !session) {
    return (
      <div className="bg-white rounded-2xl border border-rose-200 p-6 space-y-4">
        <p role="alert" className="text-sm font-semibold text-rose-700">
          {loadError}
        </p>
        <Link
          to="/checkout"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700 hover:underline"
        >
          <ArrowLeft className="w-4 h-4" /> Quay lại Giỏ hàng &amp; Đơn hàng
        </Link>
      </div>
    );
  }

  if (!session) return null;

  const isPaid = session.status === 'CONFIRMED' || session.status === 'COMPLETED';
  const isCancelled = session.status === 'CANCELLED';
  const isSandboxOrder = Boolean(session.sandboxEnabled ?? session.payment?.sandboxEnabled);
  const sepayCheckout = session.sepayCheckout?.enabled ? session.sepayCheckout : null;
  const qrImageSrc = isSandboxOrder ? session.qrDataUrl : session.vietqrUrl;
  const activePayment = session.payment || {};
  const lineItems = session.items || [];
  const totalQuantity =
    session.totalQuantity ?? lineItems.reduce((s, it) => s + Number(it.Quantity || 0), 0);

  return (
    <div className="space-y-6">
      {/* Thanh điều hướng trên cùng */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/checkout"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700 hover:text-emerald-800 hover:underline"
        >
          <ArrowLeft className="w-4 h-4" /> Quay lại Giỏ hàng &amp; Đơn hàng của tôi
        </Link>

        <div className="flex flex-wrap items-center gap-2">
          {(isSandboxOrder || sepayCheckout) && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-900 border border-emerald-300">
              <Zap className="w-3.5 h-3.5" />
              {PROVIDER_LABELS[session.provider] || 'VietQR Sandbox'}
            </span>
          )}
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold border ${
              STATUS_BADGE[session.status] || 'bg-slate-100 text-slate-700 border-slate-200'
            }`}
          >
            {isPaid ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : isCancelled ? (
              <XCircle className="w-3.5 h-3.5" />
            ) : (
              <Clock className="w-3.5 h-3.5" />
            )}
            {ORDER_STATUSES[session.status] || session.status}
          </span>
        </div>
      </div>

      {/* Thanh tiến trình 3 bước */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 grid grid-cols-1 sm:grid-cols-3 gap-3 shadow-sm">
        <div className="flex items-center gap-3 p-2.5 rounded-xl bg-emerald-50/70 border border-emerald-200">
          <div className="w-7 h-7 rounded-full bg-emerald-600 text-white text-xs font-bold flex items-center justify-center shrink-0">
            ✓
          </div>
          <div>
            <div className="text-xs font-bold text-emerald-950">Bước 1 · Khởi tạo đơn hàng</div>
            <div className="text-[11px] text-emerald-800">Đã trừ kho &amp; ký HMAC-SHA256</div>
          </div>
        </div>

        <div
          className={`flex items-center gap-3 p-2.5 rounded-xl border ${
            isPaid
              ? 'bg-emerald-50/70 border-emerald-200'
              : isCancelled
              ? 'bg-rose-50/70 border-rose-200'
              : 'bg-sky-50 border-sky-300'
          }`}
        >
          <div
            className={`w-7 h-7 rounded-full text-white text-xs font-bold flex items-center justify-center shrink-0 ${
              isPaid ? 'bg-emerald-600' : isCancelled ? 'bg-rose-600' : 'bg-sky-600'
            }`}
          >
            {isPaid ? '✓' : isCancelled ? '✕' : '2'}
          </div>
          <div>
            <div className="text-xs font-bold text-slate-900">Bước 2 · Thanh toán VietQR</div>
            <div className="text-[11px] text-slate-600">
              {isPaid
                ? 'Đã xác nhận thanh toán'
                : isCancelled
                ? 'Đơn hàng đã bị hủy'
                : 'Quét mã qua cổng SePay Sandbox'}
            </div>
          </div>
        </div>

        <div
          className={`flex items-center gap-3 p-2.5 rounded-xl border ${
            isPaid ? 'bg-emerald-50/70 border-emerald-200' : 'bg-slate-50 border-slate-200'
          }`}
        >
          <div
            className={`w-7 h-7 rounded-full text-xs font-bold flex items-center justify-center shrink-0 ${
              isPaid ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-600'
            }`}
          >
            {isPaid ? '✓' : '3'}
          </div>
          <div>
            <div className="text-xs font-bold text-slate-900">Bước 3 · Nhận Bản quyền Số</div>
            <div className="text-[11px] text-slate-600">
              {isPaid ? 'Đã mở khóa Key & Signed URL' : 'Mở khóa tự động sau Bước 2'}
            </div>
          </div>
        </div>
      </div>

      {verifyingSepay && (
        <div className="p-4 rounded-2xl bg-sky-50 border border-sky-200 text-sm text-sky-900 flex items-center gap-2.5">
          <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
          <span>Đang đối soát trạng thái thanh toán trực tiếp với máy chủ SePay Sandbox…</span>
        </div>
      )}

      {paymentNotice && (
        <div
          role="status"
          className={`p-4 rounded-2xl border text-sm font-medium ${
            paymentNotice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : paymentNotice.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          {paymentNotice.message}
        </div>
      )}

      {/* Khối nội dung 2 cột: Cổng thanh toán (trái) & Hóa đơn chi tiết (phải) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-5">
          {session.status === 'PENDING' && (
            <>
              {/* Khối 1: Cổng thanh toán chính thức SePay VietQR Sandbox */}
              {sepayCheckout && (
                <section className="bg-white rounded-2xl border-2 border-emerald-300 p-6 shadow-sm space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <span className="inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wide bg-emerald-100 text-emerald-900 border border-emerald-200">
                        Khuyên dùng · {sepayCheckout.env.toUpperCase()}
                      </span>
                      <h1 className="text-lg font-bold text-slate-900">
                        Cổng Thanh toán VietQR SePay ({sepayCheckout.merchantId})
                      </h1>
                      <p className="text-xs text-slate-600">
                        Chuyển sang giao diện cổng thanh toán VietQR chính thức của SePay với chữ ký bảo mật{' '}
                        <code className="font-mono bg-slate-100 px-1.5 py-0.5 rounded">HMAC-SHA256</code>.
                      </p>
                    </div>
                    <div className="text-right">
                      <div className="text-xs text-slate-500">Số tiền thanh toán</div>
                      <div className="text-2xl font-extrabold text-emerald-700">
                        {Number(session.totalAmount).toLocaleString('vi-VN')} đ
                      </div>
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-emerald-50/80 border border-emerald-200 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Mã hóa đơn đối soát SePay:{' '}
                      <strong className="font-mono">{sepayCheckout.invoiceNumber}</strong>
                    </span>
                    <span className="text-emerald-800">Tự động quay về &amp; kích hoạt Key sau khi thanh toán</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <form action={sepayCheckout.checkoutUrl} method="POST" className="flex-1 min-w-[240px]">
                      {Object.keys(sepayCheckout.checkoutFormFields).map((field) => (
                        <input
                          key={field}
                          type="hidden"
                          name={field}
                          value={sepayCheckout.checkoutFormFields[field]}
                        />
                      ))}
                      <button
                        type="submit"
                        className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm inline-flex items-center justify-center gap-2 shadow-sm transition"
                      >
                        <ExternalLink className="w-4 h-4" />
                        Mở Cổng Quét Mã VietQR SePay
                      </button>
                    </form>

                    <button
                      type="button"
                      disabled={verifyingSepay}
                      onClick={handleVerifySepayPayment}
                      className="py-3 px-4 rounded-xl bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 font-semibold text-sm inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-4 h-4 ${verifyingSepay ? 'animate-spin' : ''}`} />
                      {verifyingSepay ? 'Đang đối soát…' : 'Kiểm tra kết quả SePay'}
                    </button>
                  </div>
                </section>
              )}

              {/* Khối 2: Mã QR trực tiếp & Giả lập nhanh nội bộ */}
              <section className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-bold text-slate-900 flex items-center gap-2 text-base">
                    <QrCode className="w-5 h-5 text-sky-600" />
                    {sepayCheckout
                      ? 'Thông tin chuyển khoản & Giả lập nhanh nội bộ'
                      : 'Quét mã VietQR Thanh toán Đơn hàng'}
                  </h2>
                </div>

                {isSandboxOrder && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
                    <strong>Lưu ý Sandbox:</strong> Mã QR nội bộ dưới đây dùng cho môi trường kiểm thử học tập — tuyệt đối không chuyển tiền thật.
                  </div>
                )}

                <div className="flex flex-wrap gap-6 items-start">
                  {session.paymentMethod === 'VIETQR' && (
                    <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 flex flex-col items-center space-y-2 w-60 max-w-full mx-auto sm:mx-0">
                      {loading && !qrImageSrc ? (
                        <div className="h-48 flex items-center justify-center text-xs text-slate-500">
                          Đang tạo mã QR…
                        </div>
                      ) : qrImageSrc && !qrFailed ? (
                        <img
                          src={qrImageSrc}
                          alt={`Mã VietQR đơn hàng ${session.orderId}`}
                          onError={() => setQrFailed(true)}
                          referrerPolicy="no-referrer"
                          className="w-52 h-52 object-contain bg-white rounded-lg p-1"
                        />
                      ) : (
                        <p className="text-xs text-slate-500 text-center py-8">
                          Hãy dùng nút Mở Cổng Quét Mã VietQR SePay phía trên.
                        </p>
                      )}
                      <span className="text-[11px] font-semibold tracking-wider uppercase text-slate-500">
                        {isSandboxOrder ? 'SANDBOX PREVIEW' : 'VIETQR NAPAS 247'}
                      </span>
                    </div>
                  )}

                  <div className="flex-1 min-w-[230px] text-sm space-y-2.5">
                    <div className="flex justify-between gap-2 py-1 border-b border-slate-100">
                      <span className="text-slate-500">Ngân hàng:</span>
                      <strong className="text-slate-900">{activePayment.bankId || 'MB'}</strong>
                    </div>
                    <div className="flex justify-between items-center gap-2 py-1 border-b border-slate-100">
                      <span className="text-slate-500">Số tài khoản:</span>
                      <div className="flex items-center gap-1.5">
                        <strong className="font-mono text-slate-900">{activePayment.accountNo}</strong>
                        <button
                          type="button"
                          onClick={() => handleCopyText('acc', activePayment.accountNo)}
                          className="px-2 py-0.5 rounded border border-slate-200 hover:bg-slate-50 text-xs text-slate-600"
                        >
                          {copiedField === 'acc' ? 'Đã chép' : 'Chép'}
                        </button>
                      </div>
                    </div>
                    <div className="flex justify-between gap-2 py-1 border-b border-slate-100">
                      <span className="text-slate-500">Chủ tài khoản:</span>
                      <strong className="text-slate-900">{activePayment.accountName}</strong>
                    </div>
                    <div className="flex justify-between gap-2 py-1 border-b border-slate-100">
                      <span className="text-slate-500">Số tiền chính xác:</span>
                      <strong className="text-sky-700">
                        {Number(session.totalAmount).toLocaleString('vi-VN')} đ
                      </strong>
                    </div>
                    <div className="flex flex-wrap justify-between items-center gap-2 py-1">
                      <span className="text-slate-500">Nội dung CK:</span>
                      <div className="flex items-center gap-1.5">
                        <strong className="font-mono bg-slate-100 px-2 py-0.5 rounded border border-slate-200 text-slate-900">
                          {activePayment.transferContent}
                        </strong>
                        <button
                          type="button"
                          onClick={() => handleCopyText('content', activePayment.transferContent)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 hover:bg-slate-50 text-xs text-slate-700"
                        >
                          <Copy className="w-3 h-3" />
                          {copiedField === 'content' ? 'Đã chép' : 'Chép'}
                        </button>
                      </div>
                    </div>

                    {isSandboxOrder && (
                      <div className="pt-3 flex flex-wrap gap-2.5">
                        <button
                          type="button"
                          disabled={simulating}
                          onClick={handleSimulateLocalSandbox}
                          className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-semibold text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
                        >
                          <Zap className="w-3.5 h-3.5" />
                          {simulating
                            ? 'Đang giả lập thanh toán…'
                            : 'Giả lập thanh toán nhanh (Offline Sandbox)'}
                        </button>

                        <button
                          type="button"
                          disabled={loading || simulating}
                          onClick={() => fetchPaymentSession()}
                          className="px-3 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 font-medium text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                          Làm mới trạng thái
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </section>
            </>
          )}

          {isPaid && (
            <section className="bg-white rounded-2xl border-2 border-emerald-300 p-6 shadow-sm space-y-5">
              <div className="flex items-start gap-4">
                <div className="w-12 h-12 rounded-2xl bg-emerald-100 border border-emerald-200 flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-7 h-7 text-emerald-600" />
                </div>
                <div className="space-y-1">
                  <h1 className="text-xl font-bold text-emerald-950">
                    Thanh toán Đơn hàng #{session.orderId} Thành công!
                  </h1>
                  <p className="text-sm text-slate-600">
                    Hệ thống đã xác thực toàn vẹn hóa đơn và mở khóa toàn bộ{' '}
                    <strong>{totalQuantity} bản quyền số</strong> thuộc đơn hàng này.
                  </p>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-emerald-50/80 border border-emerald-200 text-sm space-y-2">
                <div className="flex justify-between gap-2">
                  <span className="text-emerald-900">Tổng tiền đã thanh toán:</span>
                  <strong className="text-emerald-950">
                    {Number(session.totalAmount).toLocaleString('vi-VN')} đ
                  </strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-emerald-900">Trạng thái bản quyền:</span>
                  <strong className="text-emerald-700">Đã kích hoạt AES-256-GCM &amp; Signed URL 300s</strong>
                </div>
                {lastTx?.referenceNumber && (
                  <div className="flex justify-between gap-2">
                    <span className="text-emerald-900">Mã tham chiếu giao dịch:</span>
                    <strong className="font-mono text-emerald-950">{lastTx.referenceNumber}</strong>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap gap-3">
                <Link
                  to="/vault"
                  className="px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm inline-flex items-center gap-2 shadow-sm"
                >
                  <KeyRound className="w-4 h-4" />
                  Mở Kho Bản quyền Nhận Key &amp; Tải Tệp ngay
                </Link>
                <Link
                  to="/checkout"
                  className="px-4 py-3 rounded-xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 font-semibold text-sm"
                >
                  Về trang Giỏ hàng &amp; Đơn hàng
                </Link>
              </div>
            </section>
          )}

          {isCancelled && (
            <section className="bg-white rounded-2xl border border-rose-200 p-6 shadow-sm space-y-4">
              <div className="flex items-center gap-3 text-rose-800">
                <XCircle className="w-6 h-6 shrink-0" />
                <div>
                  <h1 className="text-lg font-bold">Đơn hàng #{session.orderId} đã bị hủy</h1>
                  <p className="text-xs text-rose-700">
                    Số lượng tồn kho và mã bản quyền tạm giữ của đơn này đã được hoàn trả về kho.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-3">
                <Link
                  to="/"
                  className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-sm"
                >
                  Chọn lại sản phẩm ở Danh mục
                </Link>
                <Link
                  to="/checkout"
                  className="px-4 py-2.5 rounded-xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 font-semibold text-sm"
                >
                  Quay lại Giỏ hàng &amp; Đơn hàng
                </Link>
              </div>
            </section>
          )}
        </div>

        {/* Cột phải: Tóm tắt Hóa đơn & Kiểm chứng Toàn vẹn HMAC */}
        <aside className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <ReceiptText className="w-5 h-5 text-emerald-600" />
              <h2 className="font-bold text-slate-900">Chi tiết Hóa đơn #{session.orderId}</h2>
            </div>
            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-slate-100 text-slate-700">
              {lineItems.length} mặt hàng · {totalQuantity} bản quyền
            </span>
          </div>

          <div className="text-xs text-slate-500 space-y-1">
            {session.createdAt && (
              <div>Thời gian tạo: {new Date(session.createdAt).toLocaleString('vi-VN')}</div>
            )}
            <div>
              Phương thức: <strong className="text-slate-700">{session.paymentMethod}</strong>
            </div>
          </div>

          <div className="divide-y divide-slate-100 border-y border-slate-100">
            {lineItems.map((item) => (
              <div key={item.ProductID} className="py-3 flex items-start justify-between gap-3 text-sm">
                <div>
                  <div className="font-semibold text-slate-900">{item.ProductName}</div>
                  <div className="text-xs text-slate-500">
                    Số lượng: <strong>{item.Quantity}</strong> ×{' '}
                    {Number(item.unitPrice).toLocaleString('vi-VN')} đ
                  </div>
                </div>
                <div className="font-bold text-slate-800 whitespace-nowrap">
                  {(Number(item.unitPrice) * Number(item.Quantity)).toLocaleString('vi-VN')} đ
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-sm font-semibold text-slate-700">Tổng thanh toán:</span>
            <span className="text-xl font-extrabold text-emerald-700">
              {Number(session.totalAmount).toLocaleString('vi-VN')} đ
            </span>
          </div>

          {session.note && (
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700">
              <strong>Ghi chú đơn hàng:</strong> {session.note}
            </div>
          )}

          <div className="p-3.5 rounded-xl bg-sky-50/80 border border-sky-200 space-y-2.5">
            <div className="text-xs font-semibold text-sky-950 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-sky-700" />
              Bảo vệ chống sửa giá bằng chữ ký HMAC-SHA256
            </div>
            <OrderIntegrityButton key={session.orderId} orderId={session.orderId} />
          </div>
        </aside>
      </div>
    </div>
  );
}
