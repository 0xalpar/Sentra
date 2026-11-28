/**
 * Privacy Lab: an experimental, off-by-default seam for Helius Privacy (Solana Privacy Rings).
 *
 * Status: NOT INTEGRATED. Nothing here talks to Helius. The SDK (@heliuslabs/spr, alpha) builds on
 * @solana/kit 8, while VaultGuard's core uses @solana/web3.js 1 and Anchor; it has not been added.
 * Per the Helius documentation, Privacy Rings hide the asset and amount while sender and recipient
 * stay public, and the documentation does not describe program (PDA) controlled private balances.
 * VaultGuard's PaymentRequest stores recipient, amount and label publicly, so no VaultGuard payment
 * is private, and the core payment path must not move to a Ring until a PDA-controlled private
 * escrow is confirmed by Helius.
 *
 * Server-only: reads VAULTGUARD_PRIVACY_LAB and checks whether HELIUS_API_KEY is present without
 * ever returning it.
 */

export type PrivacyLabMode = 'off' | 'devnet';
export type PrivacyLabStatus = {
  mode: PrivacyLabMode;
  integrated: false;
  label: 'Kapalı' | 'Deneysel · entegre edilmedi';
  apiKeyConfigured: boolean;
  reasons: string[];
};

export class PrivacyLabConfigError extends Error {}

export function parsePrivacyLab(env: {flag?: string; network?: string; apiKey?: string}): PrivacyLabStatus {
  const flag = env.flag?.trim() || 'off';
  if (flag !== 'off' && flag !== 'devnet') throw new PrivacyLabConfigError('VAULTGUARD_PRIVACY_LAB "off" veya "devnet" olmalı.');
  if (flag === 'devnet' && env.network !== 'devnet') throw new PrivacyLabConfigError('Privacy Lab yalnızca Devnet chain modunda açılabilir.');
  const reasons = [
    'Helius Privacy SDK bu projeye eklenmedi ve hiçbir çağrı yapılmıyor.',
    'VaultGuard ödeme kayıtları alıcı, tutar ve etiketi herkese açık saklar; ödemeler gizli değildir.',
    'Kasa PDA’sının kontrol ettiği gizli bakiye (escrow/CPI) Helius tarafından doğrulanmadı.',
  ];
  return {
    mode: flag,
    integrated: false,
    label: flag === 'off' ? 'Kapalı' : 'Deneysel · entegre edilmedi',
    apiKeyConfigured: Boolean(env.apiKey?.trim()),
    reasons,
  };
}

/** Operations a future Devnet experiment would implement. Each returns 'not_integrated' today. */
export type PrivacyRingAdapter = {
  privateDeposit(input: {owner: string; amount: bigint}): Promise<{status: 'not_integrated'}>;
  privateBalance(input: {owner: string}): Promise<{status: 'not_integrated'}>;
  privateTransfer(input: {from: string; to: string; amount: bigint}): Promise<{status: 'not_integrated'}>;
  publicWithdraw(input: {owner: string; amount: bigint}): Promise<{status: 'not_integrated'}>;
};

export const unavailablePrivacyRing: PrivacyRingAdapter = {
  privateDeposit: async () => ({status: 'not_integrated'}),
  privateBalance: async () => ({status: 'not_integrated'}),
  privateTransfer: async () => ({status: 'not_integrated'}),
  publicWithdraw: async () => ({status: 'not_integrated'}),
};

export function privacyLabStatus() {
  return parsePrivacyLab({flag: process.env.VAULTGUARD_PRIVACY_LAB, network: process.env.NEXT_PUBLIC_SOLANA_NETWORK, apiKey: process.env.HELIUS_API_KEY});
}
