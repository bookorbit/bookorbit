import { outgoing } from '../notification/channels/testing/outgoing';
import { notificationMail } from './email-channel-mail';

const mailOf = (title: string, lines: string[] = []) => notificationMail(outgoing({ message: { ...outgoing().message, title, lines } }));

describe('notificationMail', () => {
  it('shows a title in the heading as text, never as HTML', () => {
    const { html } = mailOf('<b>Dune</b> & <img src=x>', ['<i>ebook</i>']);
    // Once as the title of the page, once as its heading.
    expect(html.split('&lt;b&gt;Dune&lt;/b&gt; &amp; &lt;img src=x&gt;')).toHaveLength(3);
    expect(html).not.toMatch(/<b>Dune|<img src=x|<i>ebook/);
  });

  it('runs in the direction of its language, whatever a title begins with', () => {
    const { html } = mailOf('זמן הצהוב was approved', ['עמוס עוז · E-book']);
    expect(new Set(html.match(/dir="[^"]*"/g))).toEqual(new Set(['dir="ltr"']));
  });

  it('keeps a line break in a title out of the subject', () => {
    expect(mailOf('Dune\r\nBcc: evil@example.com\u0000').subject).toBe('Dune Bcc: evil@example.com');
  });
});
