// Reads a line from an interactive terminal without echoing it (for passwords). Nothing
// typed is written to the output, so it never appears on screen, in scroll-back or in
// shell history (it is not a command-line argument).
//
// The input must be a TTY (raw mode). Ctrl+C or Ctrl+D aborts with an error.

export class PromptAbortedError extends Error {
  constructor() {
    super('Input cancelled');
    this.name = 'PromptAbortedError';
  }
}

const MAX_LENGTH = 1024;

export function promptHidden(question, { input = process.stdin, output = process.stdout } = {}) {
  if (!input.isTTY || typeof input.setRawMode !== 'function') {
    return Promise.reject(new Error('A hidden prompt needs an interactive terminal'));
  }
  output.write(question);
  return new Promise((resolve, reject) => {
    let value = '';
    const finish = (error) => {
      input.removeListener('data', onData);
      input.setRawMode(false);
      input.pause();
      output.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    function onData(chunk) {
      for (const char of String(chunk)) {
        if (char === '\r' || char === '\n') return finish();
        if (char === '\u0003' || char === '\u0004') return finish(new PromptAbortedError());
        if (char === '\u007f' || char === '\b') {
          value = [...value].slice(0, -1).join('');
        } else if (char >= ' ' && value.length < MAX_LENGTH) {
          value += char;
        }
      }
      return undefined;
    }
    input.setEncoding('utf8');
    input.setRawMode(true);
    input.on('data', onData);
    input.resume();
  });
}
