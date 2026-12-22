import {
  ComponentProps,
  ComponentType,
  ReactElement,
  createElement,
  useState,
} from 'react';
import { lazyWithRetry } from './chunkReload';

export interface PreloadableComponent<P> {
  (props: P): ReactElement;
  preload: () => Promise<void>;
}

export function lazyPreloadable<
  T extends ComponentType<any>, // lazy pages take differing props
>(
  factory: () => Promise<{ default: T }>,
  chunkKey: string
): PreloadableComponent<ComponentProps<T>> {
  const Deferred = lazyWithRetry(factory, chunkKey);
  let loaded: T | undefined;

  function Route(props: ComponentProps<T>) {
    const [Page] = useState<ComponentType<ComponentProps<T>>>(
      () => (loaded ?? Deferred) as ComponentType<ComponentProps<T>>
    );
    return createElement(Page, props);
  }

  Route.preload = async () => {
    try {
      loaded = (await factory())?.default;
    } catch {
      loaded = undefined;
    }
  };

  return Route;
}
