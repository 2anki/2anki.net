import express from 'express';
import type UsersService from '../../services/UsersService';
import SubscriptionService from '../../services/SubscriptionService';
import { summarizeOutboundError } from '../../services/observability/summarizeOutboundError';
import type { PersistStripeSessionUseCase } from '../../usecases/checkout/PersistStripeSessionUseCase';
import type { IUserPassRepository } from '../../data_layer/UserPassRepository';

export class StripeController {
  constructor(
    private readonly usersService: UsersService,
    private readonly persistStripeSessionUseCase: PersistStripeSessionUseCase,
    private readonly userPassRepository: IUserPassRepository
  ) {}

  async checkSubscriptionStatus(req: express.Request, res: express.Response) {
    try {
      const user = await this.usersService.getUserById(
        String(res.locals.owner)
      );
      if (user == null) {
        return res.status(404).json({ message: 'User not found' });
      }

      const activeSubscriptions =
        await SubscriptionService.getUserActiveSubscriptions(user.email);
      let hasActiveSubscription =
        activeSubscriptions.length > 0 || user.patreon === true;

      if (!hasActiveSubscription) {
        const activePass = await this.userPassRepository.findActive(
          user.id,
          new Date()
        );
        hasActiveSubscription = activePass != null;
      }

      if (!hasActiveSubscription) {
        const sessionId = req.query.session_id;
        if (typeof sessionId === 'string' && sessionId.length > 0) {
          hasActiveSubscription =
            await this.persistStripeSessionUseCase.execute(sessionId, user.id);
        }
      }

      return res.json({
        authenticated: true,
        hasActiveSubscription,
        user: {
          email: user.email,
          name: user.name,
          patreon: user.patreon,
        },
      });
    } catch (error) {
      console.error(
        'Error checking subscription status:',
        summarizeOutboundError(error)
      );
      return res.status(500).json({
        authenticated: false,
        hasActiveSubscription: false,
        error: 'Internal server error',
      });
    }
  }

  async cancelUserSubscriptions(userEmail: string): Promise<void> {
    await SubscriptionService.cancelUserSubscriptions(userEmail);
  }
}
