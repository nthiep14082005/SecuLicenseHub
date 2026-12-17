import React, { useEffect, useState } from 'react';
import axiosClient from '../../api/axiosClient';

export default function AdminContactsPage() {
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setNotice('Đang tải yêu cầu…');
    axiosClient.get('/contacts', { params: { page }, signal: controller.signal }).then(({ data }) => {
      setItems(data.data);
      setTotal(data.pagination.totalPages);
      setNotice(data.data.length ? '' : 'Chưa có yêu cầu hỗ trợ.');
    }).catch(() => { if (!controller.signal.aborted) setNotice('Không tải được danh sách.'); });
    return () => controller.abort();
  }, [page]);

  async function resolve(id) {
    try {
      await axiosClient.patch('/contacts/' + id + '/resolve');
      setItems(prev => prev.map(item => item.contactId === id ? { ...item, status: 'RESOLVED' } : item));
      setNotice('');
    } catch {
      setNotice('Không thể cập nhật yêu cầu.');
    }
  }

  return <section className="space-y-4">
    <h1 className="font-bold text-xl">Yêu cầu hỗ trợ</h1>
    {notice && <p role="status">{notice}</p>}
    {items.map(item => <article key={item.contactId} className="rounded-xl bg-white border p-4 space-y-2 text-sm break-words">
      <h2 className="font-semibold">{item.subject}</h2>
      <p className="text-xs text-slate-500">{item.fullName} · {item.email} · {new Date(item.createdAt).toLocaleString('vi-VN')}</p>
      <p className="whitespace-pre-wrap">{item.message}</p>
      {item.status === 'NEW' ? <button className="bg-emerald-700 px-3 py-2 rounded-lg text-white" onClick={() => resolve(item.contactId)}>Đánh dấu đã xử lý</button> :
        <span className="text-emerald-800">Đã xử lý</span>}
    </article>)}
    {total > 1 && <div className="flex gap-4">
      <button disabled={page <= 1} onClick={() => setPage(page - 1)}>Trước</button>
      {page} / {total}
      <button disabled={page >= total} onClick={() => setPage(page + 1)}>Sau</button>
    </div>}
  </section>;
}
