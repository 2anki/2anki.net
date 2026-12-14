import { vi } from 'vitest';

const USER_AGENTS = {
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  instagramIphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 360.0.0.0',
  androidWebview:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36',
};

const TOUCH_POINTS = {
  iphone: 5,
  ipad: 5,
  mac: 0,
  instagramIphone: 5,
  androidWebview: 5,
};

export function mockDevice(device: keyof typeof USER_AGENTS): () => void {
  const userAgent = vi
    .spyOn(navigator, 'userAgent', 'get')
    .mockReturnValue(USER_AGENTS[device]);
  Object.defineProperty(navigator, 'maxTouchPoints', {
    configurable: true,
    value: TOUCH_POINTS[device],
  });
  return () => {
    userAgent.mockRestore();
    Reflect.deleteProperty(navigator, 'maxTouchPoints');
  };
}
