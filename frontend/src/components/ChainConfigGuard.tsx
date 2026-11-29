'use client';
import type {ReactNode} from 'react';
import {chainConfig, ConfigError} from '../lib/runtime-config';

/** Chain screens render only with a valid chain configuration; otherwise the reason is shown. */
export default function ChainConfigGuard({children}: {children: ReactNode}) {
  let problem = '';
  try { chainConfig(); }
  catch (error) { problem = error instanceof ConfigError ? error.message : 'Chain configuration could not be read.'; }
  if (!problem) return <>{children}</>;
  return <section className="adaptive-card adaptive-stack" role="alert">
    <h1 className="adaptive-heading">Invalid chain configuration</h1>
    <p>{problem}</p>
    <p className="adaptive-small">Environment variables are read at build time. See frontend/.env.example and rebuild the app. Demo data was not used as a fallback.</p>
  </section>;
}
