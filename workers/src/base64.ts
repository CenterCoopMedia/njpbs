/** The bytes of a base64 text. `Uint8Array.from` with a callback needs about half a second for 12 MB; this loop needs
 * about 20 ms. */
export function base64Bytes(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
