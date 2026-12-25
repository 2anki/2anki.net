import { redactEmails } from './redactEmails';

describe('redactEmails on a long unbroken run of non-Latin letters', () => {
  it('does not throw and leaves no address behind', () => {
    const run = 'я'.repeat(4.5 * 1024 * 1024);
    const input = `reader@example.com ${run}`;

    let output = '';
    expect(() => {
      output = redactEmails(input);
    }).not.toThrow();
    expect(output).not.toContain('reader@example.com');
  });
});
