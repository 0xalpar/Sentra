'use client';
import {useEffect, useState} from 'react';

type Status = {ok: boolean; mode?: string; label?: string; apiKeyConfigured?: boolean; reasons?: string[]; error?: string};

export default function PrivacyLabPage() {
  const [status, setStatus] = useState<Status | null>(null);
  useEffect(() => {
    let active = true;
    fetch('/api/privacy-lab/status', {cache: 'no-store'})
      .then(response => response.json() as Promise<Status>)
      .then(body => { if (active) setStatus(body); })
      .catch(() => { if (active) setStatus({ok: false, error: 'Durum okunamadı.'}); });
    return () => { active = false; };
  }, []);
  return <div className="adaptive-stack">
    <header><p className="adaptive-small">DENEYSEL</p><h1 className="adaptive-heading">Privacy Lab</h1></header>
    <section className="adaptive-card adaptive-stack" role="status">
      <strong>Durum: {status ? (status.ok ? status.label : 'Yapılandırma hatası') : 'yükleniyor…'}</strong>
      {status?.error && <p role="alert">{status.error}</p>}
      <p>Helius Privacy (Solana Privacy Rings) için ayrılmış, varsayılan olarak kapalı bir deney alanı. Bu sürümde gizli yatırma, gizli bakiye, gizli transfer veya açık çekim yapılmaz.</p>
      <ul>{(status?.reasons ?? []).map(reason => <li key={reason}>{reason}</li>)}</ul>
      {status?.ok && <p className="adaptive-small">Sunucuda Helius anahtarı {status.apiKeyConfigured ? 'tanımlı' : 'tanımlı değil'} (değer hiçbir zaman gösterilmez).</p>}
    </section>
  </div>;
}
