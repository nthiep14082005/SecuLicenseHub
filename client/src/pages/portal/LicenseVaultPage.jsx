import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import axiosClient from '../../api/axiosClient';
import LicenseRevealCard from '../../components/portal/LicenseRevealCardStub';

export default function LicenseVaultPage() {
  const [items, setItems] = useState([]);
  const [message, setMessage] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setItems([]);
    setMessage('Đang tải kho bản quyền…');
    axiosClient.get('/licenses/my', { signal: controller.signal }).then(({ data }) => {
      setItems(data.data);
      setMessage(data.data.length ? '' : 'Bạn chưa có bản quyền nào.');
    }).catch(() => { if (!controller.signal.aborted) setMessage('Không thể tải kho bản quyền.'); });
    return () => controller.abort();
  }, [refresh]);

  return <section className="space-y-5">
    <div className="flex items-center flex-wrap gap-4">
      <h1 className="text-2xl font-bold mr-auto">Kho bản quyền</h1>
      <Link className="text-sm text-emerald-800" to="/checkout">Lịch sử đơn hàng</Link>
      <button className="text-sm border bg-white px-3 py-2 rounded-lg" onClick={() => setRefresh(n => n + 1)}>Làm mới</button>
    </div>
    {message && <p role="status">{message}</p>}
    <div className="grid gap-4 md:grid-cols-2">
      {items.map(license => <LicenseRevealCard key={license.licenseId} license={license} />)}
    </div>
  </section>;
}
