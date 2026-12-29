import { createServer, type AddressInfo, type Socket } from 'net';

type Step = 'greeting' | 'EHLO' | 'AUTH' | 'MAIL' | 'RCPT' | 'DATA' | 'end';
/** What to say at a step instead of yes. `hang` says nothing any more, `drop` closes the connection. */
export type SmtpScript = Partial<Record<Step, string | ((line: string) => string | undefined)>>;

const YES: Record<Step, string> = {
  greeting: '220 sink',
  EHLO: '250-sink\r\n250 AUTH PLAIN',
  AUTH: '235 ok',
  MAIL: '250 ok',
  RCPT: '250 ok',
  DATA: '354 go on',
  end: '250 queued',
};

/** A mail server on this machine that keeps what it is given, and can fail at every step. */
export async function startSmtpSink(script: SmtpScript = {}) {
  const mails: { to: string; raw: string }[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket)).on('error', () => undefined);
    let buffer = '';
    let to = '';
    let raw: string[] | null = null;
    const reply = (step: Step, line = '') => {
      const scripted = script[step];
      const answer = (typeof scripted === 'function' ? scripted(line) : scripted) ?? YES[step];
      if (answer === 'drop') socket.destroy();
      else if (answer !== 'hang') socket.write(`${answer}\r\n`);
      return answer;
    };
    reply('greeting');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (let end = buffer.indexOf('\r\n'); end >= 0; end = buffer.indexOf('\r\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (raw) {
          if (line !== '.') {
            // A dot at the start of a line is doubled on the way.
            raw.push(line.replace(/^\.\./, '.'));
            continue;
          }
          mails.push({ to, raw: raw.join('\r\n') });
          raw = null;
          reply('end');
          continue;
        }
        const command = line.split(/[ :]/)[0].toUpperCase();
        if (command === 'RCPT') to = /<(.*?)>/.exec(line)?.[1] ?? '';
        if (command === 'DATA') {
          if (reply('DATA').startsWith('354')) raw = [];
        } else if (command === 'QUIT') socket.end('221 bye\r\n');
        else if (command in YES) reply(command as Step, line);
        else socket.write('250 ok\r\n');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    /** Also those that were not answered: the mail server has them. */
    mails,
    script,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

export type SmtpSink = Awaited<ReturnType<typeof startSmtpSink>>;
