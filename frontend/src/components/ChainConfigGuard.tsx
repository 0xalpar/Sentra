'use client';
import type {ReactNode} from 'react';
import {chainConfig, ConfigError} from '../lib/runtime-config';

/** Chain screens render only with a valid chain configuration; otherwise the reason is shown. */
export default function ChainConfigGuard({children}: {children: ReactNode}) {
  let problem = '';
  try { chainConfig(); }
  catch (error) { problem = error instanceof ConfigError ? error.message : 'Zincir yapılandırması okunamadı.'; }
  if (!problem) return <>{children}</>;
  return <section className="adaptive-card adaptive-stack" role="alert">
    <h1 className="adaptive-heading">Zincir yapılandırması geçersiz</h1>
    <p>{problem}</p>
    <p className="adaptive-small">Ortam değişkenleri derleme sırasında okunur. frontend/.env.example dosyasına bakın ve uygulamayı yeniden derleyin. Demo verisine geri dönülmedi.</p>
  </section>;
}
