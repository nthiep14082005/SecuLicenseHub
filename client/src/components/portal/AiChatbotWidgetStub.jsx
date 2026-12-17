import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { MessageCircle, Send, X } from 'lucide-react';
import axiosClient from '../../api/axiosClient';

export default function AiChatbotWidget() {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState([]);
  const [busy, setBusy] = useState(false);
  const thread = useRef(null);
  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [open, messages, busy]);

  async function ask(event) {
    event.preventDefault();
    const message = question.trim();
    if (!message || busy) return;
    setBusy(true);
    setMessages(prev => [...prev, { question: message }]);
    setQuestion('');
    try {
      const { data } = await axiosClient.post('/ai/chat', { message });
      setMessages(prev => [...prev, data.data]);
    } catch {
      setMessages(prev => [...prev, { reply: 'Không thể trả lời lúc này. Vui lòng thử lại.' }]);
    } finally {
      setBusy(false);
    }
  }

  return <div className="fixed bottom-4 right-4 z-40">
    {open ? <section aria-label="Tư vấn sản phẩm" className="w-[min(360px,90vw)] rounded-2xl shadow-xl border bg-white overflow-hidden">
      <div className="flex justify-between items-center px-4 py-3 bg-emerald-800 text-white">
        <h2 className="font-semibold">Tư vấn sản phẩm</h2>
        <button aria-label="Đóng" onClick={() => setOpen(false)}><X size={18} /></button>
      </div>
      <div ref={thread} aria-live="polite" className="p-4 space-y-3 h-[min(350px,52vh)] overflow-y-auto text-sm break-words">
        <p>Bạn cần tìm bản quyền hay tài nguyên nào?</p>
        {messages.map((item, index) => <div key={index} className={item.question ? 'ml-8 rounded-xl bg-emerald-50 p-3' : 'mr-4'}>
          {item.source === 'catalog' && <p className="text-xs text-slate-500">Tra cứu theo từ khóa</p>}
          <p className="whitespace-pre-wrap">{item.question || item.reply}</p>
          {item.products?.map(product => <Link key={product.ProductID} to={'/products/' + product.ProductID}
            onClick={() => setOpen(false)} className="block mt-2 p-3 border border-emerald-200 rounded-lg text-emerald-800">
            {product.ProductName} · {product.Price.toLocaleString('vi-VN')} đ →
          </Link>)}
        </div>)}
        {busy && <p>Đang tra cứu…</p>}
      </div>
      <form onSubmit={ask} className="flex p-3 border-t gap-2">
        <input className="min-w-0 flex-1 px-2" aria-label="Câu hỏi" maxLength={1000} value={question}
          onChange={e => setQuestion(e.target.value)} placeholder="Nhập câu hỏi…" />
        <button aria-label="Gửi" disabled={busy || !question.trim()} className="p-2 text-emerald-800 disabled:opacity-40"><Send size={18}/></button>
      </form>
    </section> : <button onClick={() => setOpen(true)} aria-label="Tư vấn sản phẩm" className="bg-emerald-700 text-white p-4 shadow-lg rounded-full"><MessageCircle /></button>}
  </div>;
}
