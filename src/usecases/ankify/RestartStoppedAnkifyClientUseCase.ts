import { AnkifyClientsRepositoryInterface } from '../../data_layer/ankify/AnkifyClientsRepository';
import { AnkifyNotionSubscriptionsRepositoryInterface } from '../../data_layer/ankify/AnkifyNotionSubscriptionsRepository';
import {
  ADVISORY_LOCK_NAMESPACES,
  ExclusiveRun,
} from '../../data_layer/JobLockRepository';
import {
  AnkifyAccessSubscription,
  AnkifyAccessUser,
  hasAnkifyAccess,
} from '../../lib/ankify/access';
import {
  ANKI_CLIENT_RESTARTING_MESSAGE,
  ANKI_CLIENT_RESTART_FAILED_MESSAGE,
} from '../../lib/ankify/offlineBackoff';
import { AnkifyClient } from '../../entities/ankify';
import {
  AnkifyClientChangedError,
  ContainerRestart,
  DockerUnavailableError,
} from '../../services/ankify/RacService';

export const CLIENT_RESTART_COOLDOWN_MS = 60 * 60 * 1000;

const ONE_RESTART_AT_A_TIME = 0;

export type ClientRestartOutcome =
  | 'restarted'
  | 'restart_failed'
  | 'running'
  | 'cooling_down'
  | 'busy'
  | 'docker_unavailable'
  | 'client_changed'
  | 'no_client'
  | 'not_eligible';

type RememberedOutcome = Extract<
  ClientRestartOutcome,
  'restarted' | 'restart_failed' | 'no_client' | 'not_eligible'
>;

const COOLDOWN_MESSAGES = new Map<RememberedOutcome, string>([
  ['restarted', ANKI_CLIENT_RESTARTING_MESSAGE],
  ['restart_failed', ANKI_CLIENT_RESTART_FAILED_MESSAGE],
]);

export interface AnkifyOwnerReader {
  getById(
    id: string
  ): Promise<(AnkifyAccessUser & { email?: string | null }) | null | undefined>;
}

export type ActiveSubscriptionsReader = (
  email: string
) => Promise<AnkifyAccessSubscription[]>;

export interface StoppedContainerRestarter {
  restartStoppedContainer(client: AnkifyClient): Promise<ContainerRestart>;
}

export interface RestartLock {
  runExclusivelyForId<T>(
    namespace: number,
    id: number,
    fn: () => Promise<T>
  ): Promise<ExclusiveRun<T>>;
}

export class RestartStoppedAnkifyClientUseCase {
  private readonly lastOutcomeByOwner = new Map<
    number,
    { at: number; outcome: RememberedOutcome }
  >();

  constructor(
    private readonly clients: AnkifyClientsRepositoryInterface,
    private readonly subscriptions: AnkifyNotionSubscriptionsRepositoryInterface,
    private readonly users: AnkifyOwnerReader,
    private readonly activeSubscriptionsFor: ActiveSubscriptionsReader,
    private readonly rac: StoppedContainerRestarter,
    private readonly lock: RestartLock,
    private readonly autoSyncProductId: string,
    private readonly now: () => number = Date.now
  ) {}

  async execute(
    owner: number,
    subscriptionId: number
  ): Promise<ClientRestartOutcome> {
    const recent = this.lastOutcomeByOwner.get(owner);
    if (recent != null && this.now() - recent.at < CLIENT_RESTART_COOLDOWN_MS) {
      const message = COOLDOWN_MESSAGES.get(recent.outcome);
      if (
        message != null &&
        (await this.clients.findActiveByOwner(owner)) != null
      ) {
        await this.subscriptions.recordPoll(subscriptionId, { error: message });
      }
      return 'cooling_down';
    }

    if (!(await this.isEligible(owner, subscriptionId))) {
      return this.remember(owner, 'not_eligible');
    }

    let run: ExclusiveRun<ContainerRestart | 'no_client'>;
    try {
      run = await this.lock.runExclusivelyForId(
        ADVISORY_LOCK_NAMESPACES.ankifyClientRestart,
        ONE_RESTART_AT_A_TIME,
        () => this.restartIfStopped(owner)
      );
    } catch (error) {
      if (error instanceof DockerUnavailableError) {
        console.warn(
          `[ankify-restart] Docker unavailable while checking the Anki client for owner ${owner}; retrying next tick`
        );
        return 'docker_unavailable';
      }
      if (error instanceof AnkifyClientChangedError) {
        console.info(
          `[ankify-restart] Anki client for owner ${owner} changed during the restart; retrying next tick`
        );
        return 'client_changed';
      }
      console.warn(
        `[ankify-restart] could not restart the Anki client for owner ${owner}`,
        error
      );
      this.remember(owner, 'restart_failed');
      await this.subscriptions.recordPoll(subscriptionId, {
        error: ANKI_CLIENT_RESTART_FAILED_MESSAGE,
      });
      return 'restart_failed';
    }

    if (!run.acquired) {
      return 'busy';
    }
    if (run.value === 'running') {
      return 'running';
    }
    if (run.value === 'no_client') {
      return this.remember(owner, 'no_client');
    }
    this.remember(owner, 'restarted');
    await this.subscriptions.recordPoll(subscriptionId, {
      error: ANKI_CLIENT_RESTARTING_MESSAGE,
    });
    return 'restarted';
  }

  private async isEligible(
    owner: number,
    subscriptionId: number
  ): Promise<boolean> {
    const subscription = await this.subscriptions.findById(
      subscriptionId,
      owner
    );
    if (subscription?.enabled !== true) {
      return false;
    }
    const user = await this.users.getById(String(owner));
    const activeSubscriptions =
      user?.email == null ? [] : await this.activeSubscriptionsFor(user.email);
    return hasAnkifyAccess(user, activeSubscriptions, this.autoSyncProductId);
  }

  private async restartIfStopped(
    owner: number
  ): Promise<ContainerRestart | 'no_client'> {
    const client = await this.clients.findActiveByOwner(owner);
    if (client == null) {
      return 'no_client';
    }
    return this.rac.restartStoppedContainer(client);
  }

  private remember<T extends RememberedOutcome>(owner: number, outcome: T): T {
    this.lastOutcomeByOwner.set(owner, { at: this.now(), outcome });
    return outcome;
  }
}
