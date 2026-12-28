/** What Windows answers while another program, such as a virus scanner or an open editor, still holds a file. */
const HELD = ['EPERM', 'EACCES', 'EBUSY'];

/**
 * Do something to a file, and on Windows try again for up to two seconds while another program holds it.
 * Elsewhere such an answer is about permissions and will not change, so it is passed on at once.
 */
export async function patient<T>(job: () => Promise<T>, windows = process.platform === 'win32'): Promise<T> {
  for (let wait = 10, waited = 0; ; waited += wait, wait *= 2) {
    try {
      return await job();
    } catch (e) {
      if (!windows || waited > 1200 || !HELD.includes((e as NodeJS.ErrnoException).code || '')) throw e;
      await new Promise((done) => setTimeout(done, wait));
    }
  }
}
