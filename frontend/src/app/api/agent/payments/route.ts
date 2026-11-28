import {type Idl} from '@coral-xyz/anchor';
import {accounts, chainProgram, submitInstruction, type PaymentAccount} from '../../../../lib/chain-client';
import {configuredProgramId, inspectChain, serverConnection} from '../../../../lib/chain-network';
import {createPaymentApi, memoryRateLimiter, type ConnectionLike} from '../../../../lib/payment-api';
import {explainRejection, recordRejection} from '../../../../lib/rejection-log';
import {chainConfig, serverConfig} from '../../../../lib/runtime-config';
import type {Connection} from '@solana/web3.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function enabled() {
  try { return serverConfig().agentApi; }
  catch { return false; }
}

const api = createPaymentApi({
  enabled,
  connection: () => serverConnection() as unknown as ConnectionLike,
  programId: () => configuredProgramId(),
  get idl() { return chainProgram(serverConnection()).idl as Idl; },
  inspect: async c => { await inspectChain(c as unknown as Connection, chainConfig()); },
  fetchReceipt: async (c, request) => await accounts(c as unknown as Connection).paymentRequest.fetchNullable(request) as unknown as PaymentAccount | null,
  expectedSubmit: (agent, vault, recipient, nonce, amount, expiresAt, label) => submitInstruction(serverConnection(), agent, vault, recipient, nonce, amount, expiresAt, label),
  // 30 requests per minute per agent key and per client IP, per server instance.
  allow: memoryRateLimiter(30, 60_000),
  recordRejection,
  explainRejection,
});

export const GET = api.GET;
export const POST = api.POST;
