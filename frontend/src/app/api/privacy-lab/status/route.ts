import {privacyLabStatus, PrivacyLabConfigError} from '../../../../lib/privacy-lab';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Reports the Privacy Lab state. Never returns credentials. */
export async function GET() {
  try { return Response.json({ok: true, ...privacyLabStatus()}, {headers: {'cache-control': 'no-store'}}); }
  catch (error) {
    const message = error instanceof PrivacyLabConfigError ? error.message : 'Privacy Lab durumu okunamadı.';
    return Response.json({ok: false, error: message}, {status: 503, headers: {'cache-control': 'no-store'}});
  }
}
