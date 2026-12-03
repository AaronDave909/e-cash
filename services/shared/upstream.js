'use strict';

// Calls partner-gateway /settle and maps the outcome to what bills-pay and wallet-transfer answer.
// Upstream 5xx -> 502, timeout -> 504, network failure -> 502. The upstream error_code is kept so
// the caller's completion log carries the root cause (e.g. 503_POOL_EXHAUSTED).
async function settle({ gatewayUrl, requestId, body, timeoutMs }) {
  let response;
  try {
    response = await fetch(`${gatewayUrl}/settle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Request-ID': requestId },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err.name === 'TimeoutError') {
      return { status: 504, body: { error_code: 'UPSTREAM_TIMEOUT', dependency: 'partner-gateway' } };
    }
    return { status: 502, body: { error_code: 'UPSTREAM_UNREACHABLE', dependency: 'partner-gateway' } };
  }

  const payload = await response.json().catch(() => ({}));
  if (response.ok) return { status: 200, body: payload };
  return {
    status: response.status >= 500 ? 502 : response.status,
    body: {
      error_code: payload.error_code || `UPSTREAM_${response.status}`,
      dependency: payload.dependency || 'partner-gateway',
    },
  };
}

function respondToSettle(res, requestId, result, ok) {
  if (result.status !== 200) res.locals.error_code = result.body.error_code;
  res.status(result.status).json(
    result.status === 200
      ? { ...ok, request_id: requestId }
      : { status: 'failed', ...result.body, request_id: requestId },
  );
}

module.exports = { settle, respondToSettle };
