/**
 * A reading that replaces what is on screen: one failure is tried again, and
 * only the second is the caller's to show.
 * @template T
 * @param {() => Promise<T>} read
 */
export async function twice(read, wait = 1000) {
  try {
    return await read();
  } catch (err) {
    if (err.cancelled) throw err;
    await new Promise((r) => setTimeout(r, wait));
    return read();
  }
}
