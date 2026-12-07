import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { promptHidden, PromptAbortedError } from './hidden-prompt.js';

// A fake terminal: records raw-mode changes and everything written to the output.
function fakeTerminal({ isTTY = true } = {}) {
  const input = new EventEmitter();
  input.isTTY = isTTY;
  input.rawModes = [];
  input.setRawMode = (on) => input.rawModes.push(on);
  input.setEncoding = () => {};
  input.resume = () => {};
  input.pause = () => {};
  const written = [];
  const output = { write: (text) => written.push(text) };
  return { input, output, written };
}

describe('promptHidden', () => {
  it('returns what was typed without ever writing it to the output', async () => {
    const { input, output, written } = fakeTerminal();
    const answer = promptHidden('Password: ', { input, output });
    input.emit('data', 'correct horse');
    input.emit('data', ' battery staple\r');
    expect(await answer).toBe('correct horse battery staple');
    expect(written.join('')).toBe('Password: \n');
    expect(input.rawModes).toEqual([true, false]); // raw mode restored
    expect(input.listenerCount('data')).toBe(0);
  });

  it('supports backspace (including multi-byte characters)', async () => {
    const { input, output } = fakeTerminal();
    const answer = promptHidden('Password: ', { input, output });
    input.emit('data', 'abc🔒\u007fd\b\bX\n');
    expect(await answer).toBe('abX');
  });

  it('aborts on Ctrl+C and Ctrl+D and restores the terminal', async () => {
    for (const key of ['\u0003', '\u0004']) {
      const { input, output } = fakeTerminal();
      const answer = promptHidden('Password: ', { input, output });
      input.emit('data', `secret${key}`);
      await expect(answer).rejects.toBeInstanceOf(PromptAbortedError);
      expect(input.rawModes).toEqual([true, false]);
    }
  });

  it('refuses to run without an interactive terminal', async () => {
    const { input, output, written } = fakeTerminal({ isTTY: false });
    await expect(promptHidden('Password: ', { input, output })).rejects.toThrow(
      /interactive terminal/,
    );
    expect(written).toEqual([]);
  });
});
