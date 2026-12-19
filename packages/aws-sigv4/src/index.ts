/** Sign the exact headers and payload sent to AWS, using Workers Web Crypto. */
export async function signV4({
  method, path, region, service, headers, body, secretAccessKey, accessKeyId,
}: {
  method: string;
  path: string;
  region: string;
  service: string;
  headers: Record<string, string>;
  body: string;
  secretAccessKey: string;
  accessKeyId: string;
}): Promise<{ authorization: string; xAmzDate: string }> {
  const xAmzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const sortedHeaders = Object.entries({ ...headers, 'x-amz-date': xAmzDate })
    .map(([name, value]) => [name.toLowerCase(), value.replace(/\s+/g, ' ').trim()])
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const signedHeaders = sortedHeaders.map(([name]) => name).join(';');
  const canonicalHeaders = sortedHeaders.map(([name, value]) => `${name}:${value}\n`).join('');
  const canonicalRequest = [
    method, path, '', canonicalHeaders, signedHeaders, await sha256Hex(body),
  ].join('\n');
  const date = xAmzDate.slice(0, 8);
  const credentialScope = `${date}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256', xAmzDate, credentialScope, await sha256Hex(canonicalRequest),
  ].join('\n');
  const kDate = await hmacSha256(`AWS4${secretAccessKey}`, date);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signature = hex(await hmacSha256(kSigning, stringToSign));
  return {
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    xAmzDate,
  };
}

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(data: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data)));
}

async function hmacSha256(key: string | ArrayBuffer, data: string): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw', typeof key === 'string' ? new TextEncoder().encode(key) : key,
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  return crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(data));
}
