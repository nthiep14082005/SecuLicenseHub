import React, { useEffect, useState } from 'react';
import axiosClient from '../../api/axiosClient';

export default function LicenseRevealCard({ license }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = ['CONFIRMED', 'COMPLETED'].includes(license.status);
  useEffect(() => {
    if (!key) return;
    const timer = setTimeout(() => setKey(''), 30000);
    return () => clearTimeout(timer);
  }, [key]);

  async function request(action) {
    setError('');
    if (action === 'reveal' && key) return setKey('');
    setBusy(true);
    try {
      const { data } = await axiosClient.post(`/licenses/${license.licenseId}/${action}`);
      if (action === 'reveal') setKey(data.data.licenseKey);
      else {
        const api = new URL(axiosClient.defaults.baseURL, window.location.origin);
        const url = new URL(data.data.downloadUrl, api);
        if (url.origin !== api.origin) throw new Error();
        window.location.assign(url.href);
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Yêu cầu thất bại. Vui lòng thử lại.');
    } finally {
      setBusy(false);
    }
  }

  return <article className="bg-white border border-emerald-100 rounded-2xl p-5 space-y-3 shadow-sm">
    <p className="text-xs text-slate-500">Đơn #{license.orderId} · License #{license.licenseId}</p>
    <h2 className="font-bold">{license.ProductName}</h2>
    <code className="block bg-slate-50 rounded-lg p-3 break-all">{key || license.maskedKey}</code>
    {active ? <div className="flex gap-3 text-sm">
      <button disabled={busy} onClick={() => request('reveal')} className="bg-emerald-700 text-white rounded-lg px-3 py-2">{key ? 'Ẩn mã' : 'Xem mã'}</button>
      {license.hasFile && <button disabled={busy} onClick={() => request('download-link')} className="border rounded-lg px-3 py-2">Tải tài nguyên</button>}
    </div> : <p className="text-amber-800 text-sm">Đang chờ xác nhận thanh toán</p>}
    {license.FileSha256 && <p className="break-all text-xs text-slate-500">SHA-256 · {license.FileSha256}</p>}
    {error && <p role="alert" className="text-rose-700">{error}</p>}
  </article>;
}
