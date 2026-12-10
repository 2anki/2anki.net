import { vi } from 'vitest';

import {
  isDisposableEmail,
  isDisposableEmailDomain,
  isOnThrowawayMailHost,
  type MailHostLookup,
} from './isDisposableEmail';

function mailHosts(table: Record<string, string[]>): MailHostLookup {
  return vi.fn(async (domain: string) => table[domain] ?? []);
}

describe('isDisposableEmailDomain', () => {
  it.each([
    'learner@yopmail.com',
    'learner@10minutemail.com',
    'Learner@YOPMAIL.COM',
  ])('flags %s from the vendored list', (email) => {
    expect(isDisposableEmailDomain(email)).toBe(true);
  });

  it('flags a subdomain of a listed domain', () => {
    expect(isDisposableEmailDomain('learner@inbox.yopmail.com')).toBe(true);
  });

  it.each(['learner@gmail.com', 'learner@uni.edu', 'learner@example.com'])(
    'leaves %s alone',
    (email) => {
      expect(isDisposableEmailDomain(email)).toBe(false);
    }
  );

  it.each(['', 'no-at-sign', 'trailing@', '@'])(
    'answers false for the malformed address %j',
    (email) => {
      expect(isDisposableEmailDomain(email)).toBe(false);
    }
  );
});

describe('isOnThrowawayMailHost', () => {
  it('reads the mail host of a listed domain too, so each signal can be measured alone', async () => {
    const lookup = mailHosts({ 'yopmail.com': ['mx.yopmail.com'] });

    await expect(
      isOnThrowawayMailHost('learner@yopmail.com', lookup)
    ).resolves.toBe(true);
  });

  it('leaves a privacy relay alone without a lookup', async () => {
    const lookup = mailHosts({});

    await expect(isOnThrowawayMailHost('alias@duck.com', lookup)).resolves.toBe(
      false
    );
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe('isDisposableEmail', () => {
  it('flags a listed domain without a DNS lookup', async () => {
    const lookup = mailHosts({});

    await expect(
      isDisposableEmail('learner@yopmail.com', lookup)
    ).resolves.toBe(true);
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each([
    ['mx.yopmail.com'],
    ['10minutemail.com'],
    ['mail.wabblywabble.com'],
    ['in.wallywatts.com.'],
  ])('flags an unlisted domain whose mail host is %s', async (host) => {
    const lookup = mailHosts({ 'fresh-rotation.example': [host] });

    await expect(
      isDisposableEmail('learner@fresh-rotation.example', lookup)
    ).resolves.toBe(true);
  });

  it('leaves a domain hosted on an ordinary mail service alone', async () => {
    const lookup = mailHosts({
      'school.example': ['school-example.mail.protection.outlook.com'],
    });

    await expect(
      isDisposableEmail('learner@school.example', lookup)
    ).resolves.toBe(false);
  });

  it('does not match a mail host that only ends with the same letters', async () => {
    const lookup = mailHosts({ 'look.example': ['mx.notyopmail.com'] });

    await expect(
      isDisposableEmail('learner@look.example', lookup)
    ).resolves.toBe(false);
  });

  it('counts a lookup that fails as not disposable', async () => {
    const lookup: MailHostLookup = vi.fn(async () => {
      throw new Error('ENOTFOUND');
    });

    await expect(
      isDisposableEmail('learner@gone.example', lookup)
    ).resolves.toBe(false);
  });

  it.each([
    'relay@privaterelay.appleid.com',
    'alias@duck.com',
    'alias@mozmail.com',
    'learner@proton.me',
    'learner@protonmail.com',
    'learner@protonmail.ch',
    'learner@pm.me',
  ])('allows the privacy relay or Proton address %s', async (email) => {
    const lookup = mailHosts({});

    await expect(isDisposableEmail(email, lookup)).resolves.toBe(false);
    expect(isDisposableEmailDomain(email)).toBe(false);
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe('mainstream mail providers', () => {
  it.each([
    'gmail.com',
    'googlemail.com',
    'outlook.com',
    'hotmail.com',
    'live.com',
    'yahoo.com',
    'icloud.com',
    'aol.com',
    'gmx.de',
    'web.de',
    'yandex.ru',
    'qq.com',
    '163.com',
  ])('never flags %s, whatever the vendored list says', (domain) => {
    expect(isDisposableEmailDomain(`someone@${domain}`)).toBe(false);
  });
});
