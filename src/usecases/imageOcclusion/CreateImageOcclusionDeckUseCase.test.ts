import { vi, type Mock } from 'vitest';
import { inspect } from 'node:util';
import path from 'node:path';
import { PythonExitError } from '../../lib/anki/buildPythonExitError';
import {
  CreateImageOcclusionDeckUseCase,
  CreateImageOcclusionDeckInput,
} from './CreateImageOcclusionDeckUseCase';

vi.mock('node:fs');
vi.mock('node:child_process');

const mockGetFileContents = vi.fn();
vi.mock('../../lib/storage/StorageHandler', () => ({
  default: class {
    getFileContents = mockGetFileContents;
  },
}));

import * as nodeFs from 'node:fs';
import * as nodeChildProcess from 'node:child_process';

const mockFs = vi.mocked(nodeFs);
const mockChild = vi.mocked(nodeChildProcess);

function buildInput(
  overrides: Partial<CreateImageOcclusionDeckInput> = {}
): CreateImageOcclusionDeckInput {
  return {
    deckName: 'Test Deck',
    mode: 'hide_all',
    images: [
      {
        imageName: 'img1.jpg',
        header: '',
        rects: [{ x: 0, y: 0, w: 10, h: 10, label: '' }],
      },
    ],
    imageFiles: [{ name: 'img1.jpg', path: '/tmp/img1.jpg' }],
    isPaying: true,
    ownerId: 7,
    ...overrides,
  };
}

function buildFourImageInput(): CreateImageOcclusionDeckInput {
  const images = Array.from({ length: 4 }, (_, i) => ({
    imageName: `img${i}.jpg`,
    header: '',
    rects: [{ x: 0, y: 0, w: 10, h: 10, label: '' }],
  }));
  const imageFiles = Array.from({ length: 4 }, (_, i) => ({
    name: `img${i}.jpg`,
    path: `/tmp/img${i}.jpg`,
  }));
  return buildInput({ images, imageFiles, isPaying: false });
}

describe('CreateImageOcclusionDeckUseCase', () => {
  describe('a request with no boxes drawn', () => {
    it('answers 400 with how to fix it and never runs the deck builder', async () => {
      const useCase = new CreateImageOcclusionDeckUseCase();
      const input = buildInput({
        images: [
          { imageName: 'a.jpg', header: '', rects: [] },
          { imageName: 'b.jpg', header: '', rects: [] },
        ],
        imageFiles: [
          { name: 'a.jpg', path: '/tmp/a.jpg' },
          { name: 'b.jpg', path: '/tmp/b.jpg' },
        ],
        isPaying: true,
      });

      await expect(useCase.execute(input)).rejects.toMatchObject({
        status: 400,
        code: 'no_occlusion_boxes',
        message:
          'Draw at least one box over the part of the image to hide, then create the deck.',
      });
      expect(mockFs.mkdirSync).not.toHaveBeenCalled();
    });
  });

  describe('a free request over the image limit with no boxes', () => {
    it('answers the image limit first, as before', async () => {
      const useCase = new CreateImageOcclusionDeckUseCase();
      const input = buildFourImageInput();
      input.images = input.images.map((img) => ({ ...img, rects: [] }));

      await expect(useCase.execute(input)).rejects.toMatchObject({
        code: 'image_limit',
        status: 403,
      });
    });
  });

  describe('free tier limit enforcement', () => {
    it('rejects when a free user submits more than 3 images', async () => {
      const useCase = new CreateImageOcclusionDeckUseCase();
      await expect(useCase.execute(buildFourImageInput())).rejects.toThrow(
        'Upgrade to process more than 3 images'
      );
    });

    it('throws an ImageLimitError the client can detect by code', async () => {
      const useCase = new CreateImageOcclusionDeckUseCase();
      await expect(
        useCase.execute(buildFourImageInput())
      ).rejects.toMatchObject({
        name: 'ImageLimitError',
        status: 403,
        code: 'image_limit',
        limit: 3,
      });
    });

    it('rejects exactly 4 images for free users without touching the filesystem', async () => {
      const useCase = new CreateImageOcclusionDeckUseCase();
      await expect(useCase.execute(buildFourImageInput())).rejects.toThrow();
      expect(mockFs.mkdirSync).not.toHaveBeenCalled();
    });

    it('allows 3 images for free users (proceeds past the limit check)', async () => {
      const threeImages = Array.from({ length: 3 }, (_, i) => ({
        imageName: `img${i}.jpg`,
        header: '',
        rects: [{ x: 0, y: 0, w: 10, h: 10, label: '' }],
      }));
      const threeFiles = Array.from({ length: 3 }, (_, i) => ({
        name: `img${i}.jpg`,
        path: `/tmp/img${i}.jpg`,
      }));

      (mockFs.mkdirSync as Mock).mockImplementation(() => undefined);
      (mockFs.existsSync as Mock).mockReturnValue(false);
      (mockFs.copyFileSync as Mock).mockImplementation(() => undefined);
      (mockFs.writeFileSync as Mock).mockImplementation(() => undefined);
      (mockFs.rmSync as Mock).mockImplementation(() => undefined);

      const mockProcess = {
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: vi.fn(),
      };
      (mockChild.spawn as Mock).mockReturnValue(mockProcess);

      const useCase = new CreateImageOcclusionDeckUseCase();
      const promise = useCase.execute(
        buildInput({
          images: threeImages,
          imageFiles: threeFiles,
          isPaying: false,
        })
      );

      const closeHandler = mockProcess.on.mock.calls.find(
        ([event]) => event === 'close'
      )?.[1];

      if (closeHandler) {
        const stdoutHandler = mockProcess.stdout.on.mock.calls.find(
          ([e]) => e === 'data'
        )?.[1];
        stdoutHandler?.('/tmp/deck.apkg');
        closeHandler(0);
      }

      await expect(promise).resolves.toBe('/tmp/deck.apkg');
    });

    it('allows unlimited images for paying users', async () => {
      const manyImages = Array.from({ length: 10 }, (_, i) => ({
        imageName: `img${i}.jpg`,
        header: '',
        rects: [{ x: 0, y: 0, w: 10, h: 10, label: '' }],
      }));
      const manyFiles = Array.from({ length: 10 }, (_, i) => ({
        name: `img${i}.jpg`,
        path: `/tmp/img${i}.jpg`,
      }));

      (mockFs.mkdirSync as Mock).mockImplementation(() => undefined);
      (mockFs.existsSync as Mock).mockReturnValue(false);
      (mockFs.copyFileSync as Mock).mockImplementation(() => undefined);
      (mockFs.writeFileSync as Mock).mockImplementation(() => undefined);
      (mockFs.rmSync as Mock).mockImplementation(() => undefined);

      const mockProcess = {
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: vi.fn(),
      };
      (mockChild.spawn as Mock).mockReturnValue(mockProcess);

      const useCase = new CreateImageOcclusionDeckUseCase();
      const promise = useCase.execute(
        buildInput({
          images: manyImages,
          imageFiles: manyFiles,
          isPaying: true,
        })
      );

      const closeHandler = mockProcess.on.mock.calls.find(
        ([event]) => event === 'close'
      )?.[1];

      if (closeHandler) {
        const stdoutHandler = mockProcess.stdout.on.mock.calls.find(
          ([e]) => e === 'data'
        )?.[1];
        stdoutHandler?.('/tmp/deck.apkg');
        closeHandler(0);
      }

      await expect(promise).resolves.toBe('/tmp/deck.apkg');
    });
  });

  describe('draft images stored in S3', () => {
    const withKey = (s3Key: string, ownerId: number | null = 7) =>
      buildInput({
        ownerId,
        imageFiles: [],
        images: [
          {
            imageName: 'img1.jpg',
            header: '',
            rects: [{ x: 0, y: 0, w: 10, h: 10, label: '' }],
            s3Key,
          },
        ],
      });

    beforeEach(() => {
      mockGetFileContents.mockReset();
      (mockFs.mkdirSync as Mock).mockImplementation(() => undefined);
      (mockFs.existsSync as Mock).mockReturnValue(false);
      (mockFs.rmSync as Mock).mockImplementation(() => undefined);
    });

    it.each([
      ["another user's draft", 'io-drafts/8/a.jpg', 7],
      ['an upload outside the drafts folder', 'uploads/abc.apkg', 7],
      ['a path that climbs out of the folder', 'io-drafts/7/../8/a.jpg', 7],
      ['a signed-out caller', 'io-drafts/7/a.jpg', null],
    ])('refuses to read %s from the bucket', async (_label, key, ownerId) => {
      await expect(
        new CreateImageOcclusionDeckUseCase().execute(withKey(key, ownerId))
      ).rejects.toMatchObject({ status: 400, code: 'invalid_image_key' });
      expect(mockGetFileContents).not.toHaveBeenCalled();
    });

    it('answers 404 when the draft image is gone from the bucket', async () => {
      mockGetFileContents.mockRejectedValue(
        Object.assign(new Error('UnknownError'), { name: 'NoSuchKey' })
      );

      await expect(
        new CreateImageOcclusionDeckUseCase().execute(
          withKey('io-drafts/7/a.jpg')
        )
      ).rejects.toMatchObject({ status: 404, code: 'image_missing' });
      expect(mockGetFileContents).toHaveBeenCalledWith('io-drafts/7/a.jpg');
    });
  });

  describe('deck builder failures', () => {
    const IMAGE_NAME = 'Cardiac Anatomy Midterm.png';

    const UPLOADED = buildInput({
      images: [
        {
          imageName: IMAGE_NAME,
          header: '',
          rects: [{ x: 0, y: 0, w: 10, h: 10, label: '' }],
        },
      ],
      imageFiles: [{ name: IMAGE_NAME, path: `/tmp/${IMAGE_NAME}` }],
    });
    const FROM_DRAFT = buildInput({
      imageFiles: [],
      images: [
        {
          imageName: IMAGE_NAME,
          header: '',
          rects: [{ x: 0, y: 0, w: 10, h: 10, label: '' }],
          s3Key: `io-drafts/7/${IMAGE_NAME}`,
        },
      ],
    });

    async function runBuilder(
      input: CreateImageOcclusionDeckInput,
      stdout: string,
      stderr: string,
      exitCode: number
    ) {
      mockGetFileContents.mockResolvedValue({ Body: Buffer.from('png') });
      (mockFs.mkdirSync as Mock).mockImplementation(() => undefined);
      (mockFs.existsSync as Mock).mockReturnValue(false);
      (mockFs.copyFileSync as Mock).mockImplementation(() => undefined);
      (mockFs.writeFileSync as Mock).mockImplementation(() => undefined);
      (mockFs.rmSync as Mock).mockImplementation(() => undefined);
      const mockProcess = {
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: vi.fn(),
      };
      (mockChild.spawn as Mock).mockReturnValue(mockProcess);

      const promise = new CreateImageOcclusionDeckUseCase()
        .execute(input)
        .catch((e: unknown) => e);
      await vi.waitFor(() => expect(mockProcess.on).toHaveBeenCalled());
      const handler = (calls: unknown[][], event: string) =>
        calls.find(([e]) => e === event)?.[1] as (arg: unknown) => void;
      handler(mockProcess.stdout.on.mock.calls, 'data')(stdout);
      handler(mockProcess.stderr.on.mock.calls, 'data')(stderr);
      handler(mockProcess.on.mock.calls, 'close')(exitCode);
      return promise;
    }

    it('passes the request ID to the deck builder for its operator email', async () => {
      await runBuilder({ ...UPLOADED, requestId: 'req-7' }, '', 'boom', 1);

      const options = (mockChild.spawn as Mock).mock.calls[
        (mockChild.spawn as Mock).mock.calls.length - 1
      ][2] as {
        env?: NodeJS.ProcessEnv;
      };
      expect(options.env?.TWOANKI_REQUEST_ID).toBe('req-7');
    });

    const CRASH = `Traceback (most recent call last):\nFileNotFoundError: [Errno 2] No such file or directory: '/tmp/ws/${IMAGE_NAME}'`;

    it.each([
      ['a crash', 'an uploaded image', UPLOADED, '', CRASH, 1],
      ['a crash', 'a draft image from Notion', FROM_DRAFT, '', CRASH, 1],
      [
        'a missing apkg path',
        'an uploaded image',
        UPLOADED,
        `Wrote /tmp/ws/${IMAGE_NAME}`,
        '',
        0,
      ],
    ])(
      'answers %s for %s with a fixed message and keeps the image name out of logs',
      async (_case, _source, input, stdout, stderr, exitCode) => {
        const err = await runBuilder(input, stdout, stderr, exitCode);

        expect(err).toBeInstanceOf(PythonExitError);
        expect(err).toMatchObject({
          kind: 'unknown',
          message:
            'Something broke on our end building this deck. Try again — if it keeps failing, email support@2anki.net.',
        });
        expect(inspect(err)).not.toContain('Cardiac Anatomy');
      }
    );
  });

  describe('an image name over 255 bytes', () => {
    const LONG_NAME = `${'心臓の解剖図と冠動脈の走行'.repeat(8).slice(0, 100)}.png`;
    const rects = [{ x: 0, y: 0, w: 10, h: 10, label: '' }];

    async function build(input: CreateImageOcclusionDeckInput) {
      mockGetFileContents.mockResolvedValue({ Body: Buffer.from('png') });
      (mockFs.mkdirSync as Mock).mockImplementation(() => undefined);
      (mockFs.existsSync as Mock).mockReturnValue(false);
      (mockFs.copyFileSync as Mock).mockImplementation(() => undefined);
      (mockFs.writeFileSync as Mock).mockImplementation(() => undefined);
      (mockFs.rmSync as Mock).mockImplementation(() => undefined);
      const mockProcess = {
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: vi.fn(),
      };
      (mockChild.spawn as Mock).mockReturnValue(mockProcess);
      const promise = new CreateImageOcclusionDeckUseCase().execute(input);
      await vi.waitFor(() => expect(mockProcess.on).toHaveBeenCalled());
      const handler = (calls: unknown[][], event: string) =>
        calls.find(([e]) => e === event)?.[1] as (arg: unknown) => void;
      handler(mockProcess.stdout.on.mock.calls, 'data')('/tmp/deck.apkg');
      handler(mockProcess.on.mock.calls, 'close')(0);
      await promise;
      const writes = (mockFs.writeFileSync as Mock).mock.calls;
      const deckInfoWrite = writes.find(([dest]) =>
        String(dest).endsWith('deck_info.json')
      );
      const deckInfo = JSON.parse(String(deckInfoWrite?.[1])) as {
        images: { imageName: string }[];
      };
      return {
        written: [
          ...(mockFs.copyFileSync as Mock).mock.calls.map(([, dest]) =>
            path.basename(String(dest))
          ),
          ...writes
            .map(([dest]) => path.basename(String(dest)))
            .filter((name) => name !== 'deck_info.json'),
        ],
        deckImageNames: deckInfo.images.map((img) => img.imageName),
      };
    }

    it('writes an uploaded image under a name that fits and that the deck builder is told', async () => {
      const { written, deckImageNames } = await build(
        buildInput({
          images: [{ imageName: LONG_NAME, header: '', rects }],
          imageFiles: [{ name: LONG_NAME, path: '/tmp/upload' }],
        })
      );

      expect(Buffer.byteLength(LONG_NAME, 'utf8')).toBeGreaterThan(255);
      expect(written).toEqual(deckImageNames);
      expect(path.extname(written[0])).toBe('.png');
      expect(Buffer.byteLength(written[0], 'utf8')).toBeLessThanOrEqual(200);
    });

    it('writes a draft image under a name that fits and that the deck builder is told', async () => {
      const { written, deckImageNames } = await build(
        buildInput({
          imageFiles: [],
          images: [
            {
              imageName: LONG_NAME,
              header: '',
              rects,
              s3Key: 'io-drafts/7/draft-image',
            },
          ],
        })
      );

      expect(written).toEqual(deckImageNames);
      expect(Buffer.byteLength(written[0], 'utf8')).toBeLessThanOrEqual(200);
    });

    it('keeps a short image name exactly as uploaded', async () => {
      const { written, deckImageNames } = await build(
        buildInput({
          images: [{ imageName: 'Herz 心臓.png', header: '', rects }],
          imageFiles: [{ name: 'Herz 心臓.png', path: '/tmp/upload' }],
        })
      );

      expect(written).toEqual(['Herz 心臓.png']);
      expect(deckImageNames).toEqual(['Herz 心臓.png']);
    });
  });
});
