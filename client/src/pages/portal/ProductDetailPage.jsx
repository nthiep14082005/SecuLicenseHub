import React, { useEffect, useState } from 'react';
import axiosClient from '../../api/axiosClient';
import { imageUrl } from '../../api/imageUrl';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, FileCheck2, ShoppingBag } from 'lucide-react';
import { useCart } from '../../context/CartContext';

/**
 * [Form #4 — Thành viên B] Trang Chi tiết Gói Bản quyền (Hiển thị Checksum SHA-256).
 */
export default function ProductDetailPage() {
  const { id } = useParams();
  const { addItem } = useCart();

  const [product, setProduct] = useState(null);
  const [added, setAdded] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setProduct(null);
    setAdded(false);
    axiosClient.get('/products/' + encodeURIComponent(id), { signal: controller.signal })
      .then(({ data }) => setProduct(data.data))
      .catch(err => { if (!controller.signal.aborted) setError(err.response?.data?.message || 'Không tải được sản phẩm.'); });
    return () => controller.abort();
  }, [id]);
  if (!product) return <p role="status">{error || 'Đang tải sản phẩm…'}</p>;

  return (
    <div className="space-y-6">
      <Link to="/" className="inline-flex items-center gap-1.5 text-sm text-emerald-700 hover:text-emerald-800 hover:underline font-semibold">
        <ArrowLeft className="w-4 h-4" /> Quay lại danh mục
      </Link>

      <div className="bg-white/90 rounded-2xl border border-rose-100/80 p-6 grid grid-cols-1 md:grid-cols-2 gap-6 shadow-sm">
        {!product.PathImage || product.PathImage.includes('placehold.co/600x400/0f172a') ? (
          <div className="w-full min-h-[260px] rounded-xl bg-gradient-to-br from-emerald-100 via-white to-rose-100 border border-rose-100 flex flex-col items-center justify-center p-6 text-center">
            <span className="px-3 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-xs font-semibold mb-3">
              {product.ProductType}
            </span>
            <div className="text-lg font-bold text-slate-800 max-w-sm">{product.ProductName}</div>
          </div>
        ) : (
          <img src={imageUrl(product.PathImage)} alt={product.ProductName} className="w-full rounded-xl object-cover" />
        )}

        <div className="space-y-4">
          <span className="inline-block px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-xs font-semibold">
            {product.ProductType}
          </span>
          <h1 className="text-2xl font-bold text-slate-900">{product.ProductName}</h1>
          <div className="text-2xl font-extrabold text-emerald-700">
            {product.Price.toLocaleString('vi-VN')} đ{' '}
            <span className="text-xs font-normal text-slate-500">/ {product.Unit}</span>
          </div>
          <p className="text-sm text-slate-600">{product.Description}</p>

          <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 text-slate-800 space-y-1">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
              <FileCheck2 className="w-4 h-4" /> Mã kiểm chứng toàn vẹn tệp (SHA-256)
            </div>
            <div className="font-mono text-[11px] break-all text-slate-700">{product.FileSha256 || 'Không kèm tệp tải'}</div>
          </div>

          <button
            type="button"
            disabled={!product.Quantity} onClick={() => { addItem(product, 1); setAdded(true); }}
            className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-sm inline-flex items-center justify-center gap-2 transition"
          >
            <ShoppingBag className="w-4 h-4" /> {product.Quantity ? 'Thêm vào giỏ hàng' : 'Hết hàng'}
          </button>

          {added && <Link to="/checkout" className="block text-emerald-800">Đã thêm sản phẩm · Xem giỏ hàng →</Link>}
        </div>
      </div>
    </div>
  );
}
