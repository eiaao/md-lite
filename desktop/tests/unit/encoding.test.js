import { describe, expect, it, vi } from 'vitest';
import { AUTOSAVE_DELAY } from '../../src/lib/document.svelte.js';
import { calls, openFile, settle, setup } from './helpers.js';

async function gbkFile(answer) {
  const { platform, workbench } = await setup();
  platform.writeFile('/docs/a.txt', '你好', { encoding: 'gbk' });
  platform.ask3 = vi.fn(async () => answer);
  const { doc, ...tab } = await openFile(workbench, '/docs/a.txt');
  return { platform, workbench, doc, tab };
}

// Mirrors MoreFileTypesTests.swift, "Encodings".
describe('encodings', () => {
  it('a file is saved, reloaded and copied in the encoding it has', async () => {
    const { platform, workbench, doc } = await gbkFile();
    expect(doc.encoding).toBe('gbk');
    doc.edited('你好吗');
    await doc.save();
    expect(platform.file('/docs/a.txt')).toMatchObject({ text: '你好吗', encoding: 'gbk' });
    await workbench.reload();
    expect(calls(platform, 'read_document').at(-1).args.known).toEqual({ hash: doc.baseline.hash, encoding: 'gbk' });
    doc.edited('改');
    await workbench.duplicate('/docs/a.txt');
    expect(calls(platform, 'duplicate_file')[0].args).toMatchObject({ text: '改', encoding: 'gbk' });
  });

  it('a character it lacks asks once, and the file keeps the answer', async () => {
    const { platform, doc } = await gbkFile('no');
    doc.edited('你好😀');
    expect(await doc.save()).toBe('saved');
    doc.edited('你好😀😀');
    await doc.save();
    expect(platform.ask3).toHaveBeenCalledTimes(1);
    expect(platform.file('/docs/a.txt')).toMatchObject({ text: '你好😀😀', encoding: 'gb18030' });
  });

  it('without an answer nothing is written, the edits stay, and it does not ask again by itself', async () => {
    const { platform, workbench, doc } = await gbkFile('cancel');
    vi.useFakeTimers();
    try {
      doc.edited('你好😀');
      expect(await workbench.save()).toBe(false);
      expect(platform.file('/docs/a.txt').text).toBe('你好');
      expect(doc.dirty).toBe(true);
      expect(await workbench.closeTab()).toBe(false);
      const asked = platform.ask3.mock.calls.length;
      await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY * 2);
      await settle();
      expect(platform.ask3).toHaveBeenCalledTimes(asked);
      doc.edited('你好');
      await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY * 2);
      expect(doc.dirty).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
