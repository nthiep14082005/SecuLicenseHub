import React, { useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';

export default function VoiceMicButton({ onTranscript }) {
  const engine = useRef(null);
  const [active, setActive] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => () => engine.current?.abort(), []);

  function listen() {
    if (active) return engine.current?.stop();
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) return setNotice('Trình duyệt chưa hỗ trợ tìm kiếm bằng giọng nói.');
    setNotice('');
    try {
      const speech = new Recognition();
      engine.current = speech;
      speech.lang = 'vi-VN';
      speech.onresult = e => onTranscript(e.results[0][0].transcript.trim());
      speech.onerror = () => setNotice('Chưa nhận được giọng nói. Hãy kiểm tra quyền micro.');
      speech.onend = () => setActive(false);
      speech.start();
      setActive(true);
    } catch {
      setNotice('Không thể mở micro.');
    }
  }

  return <div className="relative">
    <button type="button" onClick={listen} aria-label={active ? 'Dừng nghe' : 'Tìm bằng giọng nói'}
      className="rounded-lg bg-emerald-100 text-emerald-800 p-2">
      {active ? <Square size={18} /> : <Mic size={18} />}
    </button>
    {notice && <button className="absolute top-full right-0 p-3 text-sm bg-white shadow rounded-lg w-48" onClick={() => setNotice('')}>{notice} ×</button>}
  </div>;
}
