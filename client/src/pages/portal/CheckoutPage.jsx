import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  KeyRound,
  Minus,
  Package,
  Plus,
  QrCode,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  ShoppingCart,
  Trash2,
  XCircle
} from 'lucide-react';
import { useCart } from '../../context/CartContext';
import axiosClient from '../../api/axiosClient';

const ORDER_STATUSES = {
  PENDING: 'Chờ thanh toán',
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

/**
 * [Form #5 — Thành viên B] Trang Giỏ hàng & Thống kê Đơn hàng (Chuyển sang Giao diện Thanh toán riêng /orders/:id/payment).
 */
export default function CheckoutPage() {
  const { items, totalAmount, totalCount, updateQuantity, removeItem, clearCart } = useCart();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [paymentMethod, setPaymentMethod] = useState('VIETQR');
  const [note, setNote] = useState('');
  const [apiNotice, setApiNotice] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const pending = useRef(false);

  const [summary, setSummary] = useState({
    totalOrders: 0,
    pendingOrders: 0,
    confirmedOrders: 0,
    cancelledOrders: 0
  });
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [history, setHistory] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [historyNotice, setHistoryNotice] = useState('');
  const [historyLoading, setHistoryLoading] = useState(false);

  // Tương thích ngược nếu có URL redirect cũ /checkout?orderId=18&payment=success -> đẩy sang trang thanh toán riêng
  useEffect(() => {
    const legacyOrderId = searchParams.get('orderId');
    const legacyPayment = searchParams.get('payment');
    if (legacyOrderId && /^[1-9]\d*$/.test(legacyOrderId) && legacyPayment) {
      const qs = new URLSearchParams();
      qs.set('payment', legacyPayment);
      if (searchParams.get('invoice')) {
        qs.set('invoice', searchParams.get('invoice'));
      }
      navigate(`/orders/${legacyOrderId}/payment?${qs.toString()}`, { replace: true });
    }
  }, [navigate, searchParams]);

  const loadOrdersAndSummary = useCallback(
    async (page = 1, filter = statusFilter, signal) => {
      setHistoryLoading(true);
      setHistoryNotice('');
      try {
        const [summaryRes, listRes] = await Promise.all([
          axiosClient.get('/orders/my/summary', { signal }),
          axiosClient.get('/orders/my', {
            params: {
              page,
              limit: 8,
              status: filter === 'ALL' ? undefined : filter
            },
            signal
          })
        ]);

        if (!signal?.aborted) {
          if (summaryRes.data?.data) {
            setSummary(summaryRes.data.data);
          }
          setHistory(listRes.data?.data || []);
          setPagination(listRes.data?.pagination || null);
        }
      } catch (error) {
        if (!signal?.aborted) {
          setHistoryNotice(
            error.response?.data?.message || 'Không tải được thống kê và danh sách đơn hàng.'
          );
        }
      } finally {
        if (!signal?.aborted) {
          setHistoryLoading(false);
        }
      }
    },
    [statusFilter]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadOrdersAndSummary(1, statusFilter, controller.signal);
    return () => controller.abort();
  }, [statusFilter, loadOrdersAndSummary]);

  const handlePlaceOrder = async (e) => {
    e.preventDefault();
    if (pending.current || items.length === 0) return;
    if (items.some((item) => !Number.isInteger(item.Quantity) || item.Quantity < 1)) {
      setApiNotice('Số lượng phải là số nguyên dương.');
      return;
    }
    pending.current = true;
    setSubmitting(true);
    setApiNotice('');
    try {
      const payload = {
        paymentMethod,
        note,
        items: items.map((it) => ({ ProductID: it.ProductID, Quantity: it.Quantity }))
      };
      const res = await axiosClient.post('/orders', payload);
      const createdOrder = res.data?.data;
      clearCart();
      if (createdOrder?.orderId) {
        // Chuyển ngay sang giao diện thanh toán riêng của đơn hàng vừa đặt
        navigate(`/orders/${createdOrder.orderId}/payment`, {
          state: { order: createdOrder }
        });
        return;
      }
      setApiNotice(res.data?.message || 'Đặt đơn thành công');
    } catch (err) {
      setApiNotice(
        err.response?.data?.message ||
          'Chưa nhận được kết quả đặt hàng. Hãy kiểm tra danh sách đơn bên dưới trước khi đặt lại.'
      );
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  };

  const filterTabs = [
    { key: 'ALL', label: 'Tất cả đơn', count: summary.totalOrders },
    { key: 'PENDING', label: 'Chờ thanh toán', count: summary.pendingOrders },
    { key: 'PAID', label: 'Đã thanh toán', count: summary.confirmedOrders },
    { key: 'CANCELLED', label: 'Đã hủy', count: summary.cancelledOrders }
  ];

  return (
    <div className="space-y-6">
      {/* Thanh Thống kê Số lượng Giỏ hàng & Đơn hàng */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-sky-50 border border-sky-200 flex items-center justify-center shrink-0">
            <ShoppingCart className="w-5 h-5 text-sky-600" />
          </div>
          <div>
            <div className="text-xs font-medium text-slate-500">Trong giỏ hàng</div>
            <div className="text-lg font-extrabold text-slate-900">
              {totalCount} <span className="text-xs font-semibold text-slate-500">bản quyền</span>
            </div>
            <div className="text-[11px] text-slate-500">{items.length} mặt hàng đã chọn</div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-indigo-50 border border-indigo-200 flex items-center justify-center shrink-0">
            <ReceiptText className="w-5 h-5 text-indigo-600" />
          </div>
          <div>
            <div className="text-xs font-medium text-slate-500">Tổng số đơn hàng</div>
            <div className="text-lg font-extrabold text-slate-900">
              {summary.totalOrders}{' '}
              <span className="text-xs font-semibold text-slate-500">đơn hàng</span>
            </div>
            <div className="text-[11px] text-slate-500">Toàn bộ lịch sử giao dịch</div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setStatusFilter('PENDING')}
          className="text-left bg-white hover:bg-amber-50/40 rounded-2xl border border-amber-200 p-4 shadow-sm flex items-center gap-3.5 transition"
        >
          <div className="w-11 h-11 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center shrink-0">
            <Clock className="w-5 h-5 text-amber-600" />
          </div>
          <div>
            <div className="text-xs font-medium text-amber-900">Đơn chờ thanh toán</div>
            <div className="text-lg font-extrabold text-amber-700">
              {summary.pendingOrders}{' '}
              <span className="text-xs font-semibold text-amber-800">đơn</span>
            </div>
            <div className="text-[11px] text-amber-700">Bấm để lọc &amp; thanh toán ngay</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('PAID')}
          className="text-left bg-white hover:bg-emerald-50/40 rounded-2xl border border-emerald-200 p-4 shadow-sm flex items-center gap-3.5 transition"
        >
          <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-5 h-5 text-emerald-600" />
          </div>
          <div>
            <div className="text-xs font-medium text-emerald-900">Đã thanh toán</div>
            <div className="text-lg font-extrabold text-emerald-700">
              {summary.confirmedOrders}{' '}
              <span className="text-xs font-semibold text-emerald-800">đơn</span>
            </div>
            <div className="text-[11px] text-emerald-700">Đã mở khóa trong Kho License</div>
          </div>
        </button>
      </section>

      {/* Khối Giỏ hàng & Khung Đặt đơn Chuyển sang Giao diện Thanh toán riêng */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2.5">
              <h1 className="text-xl font-bold text-slate-900">Giỏ hàng Bản quyền Số</h1>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
                {items.length} mặt hàng · {totalCount} bản quyền
              </span>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <Link to="/" className="font-semibold text-emerald-700 hover:underline">
                + Chọn thêm sản phẩm
              </Link>
              {items.length > 0 && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={clearCart}
                  className="text-rose-600 hover:underline font-medium disabled:opacity-50"
                >
                  Xóa giỏ hàng
                </button>
              )}
            </div>
          </div>

          {items.length === 0 ? (
            <div className="py-10 text-center space-y-3">
              <Package className="w-10 h-10 text-slate-300 mx-auto" />
              <p className="text-sm text-slate-600">
                Giỏ hàng của bạn đang trống. Hãy chọn gói bản quyền số ở trang Danh mục hoặc kiểm tra các đơn hàng bên dưới.
              </p>
              <Link
                to="/"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
              >
                Khám phá Danh mục Sản phẩm <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {items.map((item) => (
                <div
                  key={item.ProductID}
                  className="py-3.5 flex flex-wrap items-center justify-between gap-4"
                >
                  <div className="space-y-0.5 min-w-[200px] flex-1">
                    {item.ProductType && (
                      <span className="inline-block text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                        {item.ProductType}
                      </span>
                    )}
                    <div className="font-bold text-sm text-slate-900">{item.ProductName}</div>
                    <div className="text-xs text-slate-500">
                      Đơn giá: {item.Price.toLocaleString('vi-VN')} đ / {item.Unit}
                    </div>
                  </div>

                  <div className="flex items-center gap-4">
                    <div className="inline-flex items-center border border-slate-300 rounded-lg overflow-hidden bg-white">
                      <button
                        type="button"
                        disabled={submitting}
                        aria-label={`Giảm số lượng ${item.ProductName}`}
                        onClick={() => updateQuantity(item.ProductID, item.Quantity - 1)}
                        className="px-2.5 py-1.5 hover:bg-slate-100 text-slate-700 disabled:opacity-50"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <input
                        type="number"
                        min={1}
                        step={1}
                        disabled={submitting}
                        aria-label={`Số lượng ${item.ProductName}`}
                        value={item.Quantity}
                        onChange={(e) => updateQuantity(item.ProductID, Number(e.target.value))}
                        className="w-14 text-center py-1 text-sm font-semibold border-x border-slate-200 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={submitting}
                        aria-label={`Tăng số lượng ${item.ProductName}`}
                        onClick={() => updateQuantity(item.ProductID, item.Quantity + 1)}
                        className="px-2.5 py-1.5 hover:bg-slate-100 text-slate-700 disabled:opacity-50"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="text-right min-w-[105px]">
                      <div className="text-sm font-bold text-emerald-700">
                        {(item.Price * item.Quantity).toLocaleString('vi-VN')} đ
                      </div>
                      <div className="text-[11px] text-slate-400">Thành tiền</div>
                    </div>

                    <button
                      type="button"
                      disabled={submitting}
                      aria-label={`Xóa ${item.ProductName}`}
                      onClick={() => removeItem(item.ProductID)}
                      className="p-2 text-rose-600 hover:bg-rose-50 rounded-lg transition"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Khung Tóm tắt & Nút chuyển sang Giao diện Thanh toán riêng */}
        <form
          onSubmit={handlePlaceOrder}
          className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4"
        >
          <h2 className="font-bold text-slate-900 text-base">Khởi tạo Đơn &amp; Thanh toán</h2>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Phương thức thanh toán
            </label>
            <select
              value={paymentMethod}
              disabled={submitting}
              onChange={(e) => setPaymentMethod(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
            >
              <option value="VIETQR">Chuyển khoản QR (SePay VietQR Sandbox)</option>
              <option value="BANK_TRANSFER">Chuyển khoản ngân hàng</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Ghi chú đơn hàng (Tùy chọn)
            </label>
            <textarea
              rows={2}
              maxLength={2000}
              disabled={submitting}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Ghi chú xuất hóa đơn hoặc thông tin bổ sung..."
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-sm">
            <div className="flex justify-between text-slate-600 text-xs">
              <span>Số mặt hàng:</span>
              <strong className="text-slate-800">{items.length} sản phẩm</strong>
            </div>
            <div className="flex justify-between text-slate-600 text-xs">
              <span>Tổng số lượng bản quyền:</span>
              <strong className="text-slate-800">{totalCount} bản quyền</strong>
            </div>
            <div className="border-t border-slate-200 pt-2 flex items-center justify-between">
              <span className="font-semibold text-slate-700">Tổng thanh toán:</span>
              <span className="text-xl font-extrabold text-emerald-700">
                {totalAmount.toLocaleString('vi-VN')} đ
              </span>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-sky-50 border border-sky-200 text-xs text-sky-900 space-y-1">
            <div className="font-semibold flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 shrink-0" /> Giao diện Thanh toán Riêng biệt
            </div>
            <p>
              Sau khi bấm nút bên dưới, hệ thống khóa tồn kho, ký <code>HMAC-SHA256</code> và chuyển bạn sang trang Thanh toán VietQR riêng của đơn hàng.
            </p>
          </div>

          <button
            type="submit"
            disabled={submitting || items.length === 0}
            className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-50 transition"
          >
            <QrCode className="w-4 h-4" />
            {submitting ? 'Đang khởi tạo đơn hàng…' : 'Tiến hành Thanh toán →'}
          </button>

          {apiNotice && (
            <div
              role="status"
              className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900"
            >
              {apiNotice}
            </div>
          )}
        </form>
      </div>

      {/* Danh sách Đơn hàng của tôi (Tự động tải & hiển thị rõ số lượng đơn + số lượng bản quyền mỗi đơn) */}
      <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-lg font-bold text-slate-900">Đơn hàng của tôi</h2>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-50 text-indigo-800 border border-indigo-200">
              Tổng cộng: {summary.totalOrders} đơn hàng
            </span>
          </div>

          <button
            type="button"
            disabled={historyLoading || submitting}
            onClick={() => loadOrdersAndSummary(pagination?.page || 1, statusFilter)}
            className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${historyLoading ? 'animate-spin' : ''}`} />
            {historyLoading ? 'Đang tải…' : 'Làm mới danh sách'}
          </button>
        </div>

        {/* Bộ lọc trạng thái kèm số lượng đơn */}
        <div className="flex flex-wrap gap-2">
          {filterTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStatusFilter(tab.key)}
              className={`px-3.5 py-1.5 rounded-full text-xs font-semibold border transition inline-flex items-center gap-1.5 ${
                statusFilter === tab.key
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`px-1.5 py-0.2 rounded-full text-[11px] ${
                  statusFilter === tab.key ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {tab.count}
              </span>
            </button>
          ))}
        </div>

        {historyNotice && (
          <p role="status" className="text-sm text-rose-700">
            {historyNotice}
          </p>
        )}

        {!historyLoading && history.length === 0 && (
          <div className="py-8 text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-xl">
            Chưa có đơn hàng nào trong mục này.
          </div>
        )}

        <div className="space-y-3">
          {history.map((entry) => {
            const entryItems = entry.items || [];
            const entryQty = entryItems.reduce((sum, it) => sum + Number(it.Quantity || 0), 0);
            const isPaid = entry.status === 'CONFIRMED' || entry.status === 'COMPLETED';
            const isPending = entry.status === 'PENDING';

            return (
              <div
                key={entry.orderId}
                className="border border-slate-200 hover:border-emerald-300 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4 transition"
              >
                <div className="space-y-1.5 min-w-[240px] flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-extrabold text-slate-900 text-sm">
                      Đơn hàng #{entry.orderId}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                        STATUS_BADGE[entry.status] || 'bg-slate-100 text-slate-700 border-slate-200'
                      }`}
                    >
                      {isPaid ? (
                        <CheckCircle2 className="w-3 h-3" />
                      ) : entry.status === 'CANCELLED' ? (
                        <XCircle className="w-3 h-3" />
                      ) : (
                        <Clock className="w-3 h-3" />
                      )}
                      {ORDER_STATUSES[entry.status] || entry.status}
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-semibold">
                      {entryItems.length} mặt hàng · {entryQty} bản quyền
                    </span>
                    {entry.createdAt && (
                      <span className="text-xs text-slate-400">
                        {new Date(entry.createdAt).toLocaleString('vi-VN')}
                      </span>
                    )}
                  </div>

                  <p className="text-xs text-slate-600 line-clamp-1">
                    {entryItems
                      .map((it) => `${it.ProductName} (×${it.Quantity})`)
                      .join(' · ')}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <div className="text-right mr-1">
                    <div className="text-sm font-extrabold text-slate-900">
                      {Number(entry.totalAmount).toLocaleString('vi-VN')} đ
                    </div>
                    <div className="text-[11px] text-slate-500">{entry.paymentMethod}</div>
                  </div>

                  {isPending ? (
                    <Link
                      to={`/orders/${entry.orderId}/payment`}
                      state={{ order: entry }}
                      className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm"
                    >
                      Thanh toán ngay <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  ) : isPaid ? (
                    <div className="flex items-center gap-2">
                      <Link
                        to={`/orders/${entry.orderId}/payment`}
                        state={{ order: entry }}
                        className="px-3 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-semibold"
                      >
                        Xem biên lai
                      </Link>
                      <Link
                        to="/vault"
                        className="px-3 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-xs font-bold inline-flex items-center gap-1"
                      >
                        <KeyRound className="w-3.5 h-3.5" /> Kho License
                      </Link>
                    </div>
                  ) : (
                    <Link
                      to={`/orders/${entry.orderId}/payment`}
                      state={{ order: entry }}
                      className="px-3 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-600 border border-slate-200 text-xs font-semibold"
                    >
                      Xem chi tiết
                    </Link>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {pagination?.totalPages > 1 && (
          <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-sm">
            <span className="text-xs text-slate-500">
              Trang {pagination.page} / {pagination.totalPages} ({pagination.totalItems} đơn)
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={historyLoading || pagination.page <= 1}
                onClick={() => loadOrdersAndSummary(pagination.page - 1, statusFilter)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold disabled:opacity-40"
              >
                ← Trang trước
              </button>
              <button
                type="button"
                disabled={historyLoading || pagination.page >= pagination.totalPages}
                onClick={() => loadOrdersAndSummary(pagination.page + 1, statusFilter)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold disabled:opacity-40"
              >
                Trang sau →
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
