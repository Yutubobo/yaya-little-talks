export function readAppPassphrase(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export const SECRET_PLACEHOLDER_MARKERS = [
  'replace-with', 'replace_with', 'replacewith', 'replace-this', 'replace_this',
  'change-me', 'change_me', 'change.me', 'changeme', 'change-this', 'change_this',
  'your-password', 'your_password', 'example-password', 'placeholder',
];

/** 公开示例里的占位值（replace-with-* / change-me 等）即使长度合规，也不能当秘密使用。 */
export function isPlaceholderSecret(value) {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return SECRET_PLACEHOLDER_MARKERS.some((marker) => text.includes(marker));
}

export function validAppPassphrase(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length >= 12 && text.length <= 256 && !isPlaceholderSecret(text);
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
