const allowed = new Set(['https:', 'http:', 'mailto:']);

/** Opens a web or mail address outside the app. Other schemes can start programs, so they do not. */
export async function openOutside(
  address: string,
  open: (address: string) => Promise<void>,
): Promise<boolean> {
  const url = URL.parse(address);
  if (url === null || !allowed.has(url.protocol)) return false;
  await open(url.href);
  return true;
}
