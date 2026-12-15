export function readAppPassphrase(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function validAppPassphrase(value) {
  return value.length >= 12 && value.length <= 256;
}

async function sha256(value) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}

export async function appPassphraseMatches(input, expected) {
  const supplied = typeof input === 'string' ? input : '';
  const [inputHash, expectedHash] = await Promise.all([sha256(supplied), sha256(expected)]);
  let difference = 0;
  for (let index = 0; index < inputHash.length; index += 1) difference |= inputHash[index] ^ expectedHash[index];
  return difference === 0;
}
