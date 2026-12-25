import { join } from 'node:path';
import { vi } from 'vitest';

import IndexController from '../controllers/IndexController/IndexController';
import { MAX_FORM_FIELDS } from '../lib/misc/multipartCountLimits';
import {
  answerWithReceivedParts,
  probeForm,
  startProbeServer,
} from '../test/multipartProbe';
import DefaultRouter, { CONTACT_MAX_ATTACHMENTS } from './DefaultRouter';

describe('POST /api/contact-us part limits', () => {
  let probe: Awaited<ReturnType<typeof startProbeServer>>;
  const contactUs = vi.spyOn(IndexController.prototype, 'contactUs');

  beforeAll(async () => {
    contactUs.mockImplementation(async (req, res) => {
      answerWithReceivedParts(req, res);
      return res;
    });
    probe = await startProbeServer(DefaultRouter());
  });

  afterAll(async () => {
    await probe.close();
    contactUs.mockRestore();
  });

  beforeEach(() => {
    contactUs.mockClear();
  });

  const post = (form: FormData) =>
    fetch(`${probe.url}/api/contact-us`, { method: 'POST', body: form });

  it('takes every allowed attachment and form field', async () => {
    const res = await post(
      probeForm({
        fileField: 'attachments',
        fileCount: CONTACT_MAX_ATTACHMENTS,
        fieldCount: MAX_FORM_FIELDS,
      })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      files: CONTACT_MAX_ATTACHMENTS,
      fields: MAX_FORM_FIELDS,
    });
  });

  it('refuses one attachment past the cap before the handler runs', async () => {
    const res = await post(
      probeForm({
        fileField: 'attachments',
        fileCount: CONTACT_MAX_ATTACHMENTS + 1,
      })
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'unknown' });
    expect(contactUs).not.toHaveBeenCalled();
  });

  it('refuses one form field past the cap before the handler runs', async () => {
    const res = await post(probeForm({ fieldCount: MAX_FORM_FIELDS + 1 }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'unknown' });
    expect(contactUs).not.toHaveBeenCalled();
  });

  it('matches the cap the contact page applies before sending', async () => {
    const webLimits: Record<string, unknown> = await import(
      join(__dirname, '../../web/src/pages/ContactPage/contactLimits.ts')
    );
    expect(webLimits.CONTACT_MAX_ATTACHMENTS).toBe(CONTACT_MAX_ATTACHMENTS);
  });
});
